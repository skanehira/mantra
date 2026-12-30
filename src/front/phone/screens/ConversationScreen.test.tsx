import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  assistantText,
  conversationFixture,
  createMemoryNavigation,
  question,
  snapshot,
  userMessage,
} from "../phone.test-support";
import { ConversationApiError } from "../../lib/conversation/api";
import type { Event, Snapshot } from "../../lib/conversation/types";
import type { ServerMessage } from "../../../shared/ws";
import type { StockItem, Thread } from "../../../shared/stock";
import { formatStockInstructions } from "../../../shared/stock-message";
import { ConversationScreen, threadActionRow } from "./ConversationScreen";
import { appServices, openPhone } from "../app.test-support";

const scrolled: Element[] = [];
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  scrolled.length = 0;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});
afterEach(() => cleanup());

async function open(
  fixture: ReturnType<typeof conversationFixture>,
  tail = false,
  focusSeq: number | null = null,
) {
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={tail}
          focusSeq={focusSeq}
          services={fixture.services}
          navigation={createMemoryNavigation("/conversations/c1")}
        />
      </SWRConfig>,
    );
  });
  await screen.findByRole("textbox", { name: "返事" });
}

const replyBox = () => screen.getByRole("textbox", { name: "返事" }) as HTMLTextAreaElement;

function multiQuestion(seq: number, labels: string[]): Event {
  const event = question(seq, labels);
  if (event.type !== "question") throw new Error("質問が必要です");
  return {
    ...event,
    payload: {
      ...event.payload,
      questions: event.payload.questions.map((item) => ({ ...item, multi_select: true })),
    },
  } as Event;
}

function receiveDeliveredReply(fixture: ReturnType<typeof conversationFixture>) {
  const store = fixture.stores.get("c1")!;
  const body = fixture.api.send.mock.lastCall![1];
  store.receiveEvent({
    type: "user_message",
    seq: store.receivedThrough() + 1,
    createdAt: fixture.clock.now(),
    payload: {
      text: body.text,
      images: [],
      origin: "developer",
      client_ids: [body.clientMessageId],
      retract: {
        sdk_uuid: "sent",
        resume_at: null,
        first: true,
        before: { run_state: "idle", stop_reason: null, resets_at: null },
      },
    },
  });
}

it("（US-029）返事の入力中も会話の中だけで新着を追い、上に戻って読んでいるときは位置を保つ", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "調べて")]);
  await open(fixture, true);
  const store = fixture.stores.get("c1")!;
  const history = screen.getByRole("main");
  act(() => replyBox().focus());
  fireEvent.change(replyBox(), { target: { value: "日本" } });
  Object.defineProperties(history, {
    clientHeight: { value: 300 },
    scrollHeight: { value: 800 },
  });

  await act(async () => store.receiveEvent(assistantText(2, "途中経過です")));
  const followed = history.scrollTop;
  history.scrollTop = 100;
  fireEvent.scroll(history);
  await act(async () => store.receiveEvent(assistantText(3, "結果です")));

  expect({ followed, reading: history.scrollTop, scrolled }).toEqual({
    followed: 500,
    reading: 100,
    scrolled: [],
  });
});

it("（US-028）判断待ちの会話を開くと、未読の先頭に「ここから未読」を出して、そこを画面の上端に出す", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 2, runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "前の回答"),
    assistantText(3, "新しい回答"),
    question(4, ["30 分", "1 時間"]),
  ]);

  await open(fixture);

  expect(scrolled.map((element) => element.textContent)).toEqual(["ここから未読"]);
  expect(screen.getByText("ここから未読").parentElement?.textContent).toBe(
    "ここから未読文字を長押しで選ぶと質問・指示を書けます•新しい回答",
  );
});

it("未読の先頭がツールの実行の会話を開くと、畳んだツールの行の前に「ここから未読」を出して画面の上端に出し、続く AI の発言に長押しの案内を付ける", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 1, runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    {
      type: "tool_use",
      payload: { tool_use_id: "t", name: "Read", input: {}, parent_tool_use_id: null },
      seq: 2,
      createdAt: 2000,
    } as never,
    assistantText(3, "読みました"),
    question(4, ["30 分", "1 時間"]),
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    next: screen.getByText("ここから未読").nextElementSibling?.textContent,
    hint: screen.getByText(/文字を長押し/).textContent,
  }).toEqual({
    scrolled: ["ここから未読"],
    next: "● Read()",
    hint: "文字を長押しで選ぶと質問・指示を書けます",
  });
});

it("（US-081）スマホの会話で、未読の先頭の記録がまとまりの途中にあるときは、その記録から新しいまとまりになり、未読の区切りはまとまりの行の前に出る", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 3, runState: "waiting_answer" }), [
    userMessage(1, "調べて"),
    {
      type: "tool_use",
      payload: { tool_use_id: "a1", name: "Agent", input: {}, parent_tool_use_id: null },
      seq: 2,
      createdAt: 2000,
    } as never,
    { type: "subagent_started", payload: { tool_use_id: "a1" }, seq: 3, createdAt: 3000 } as never,
    { type: "subagent_ended", payload: { tool_use_id: "a1" }, seq: 4, createdAt: 4000 } as never,
    {
      type: "tool_result",
      payload: { tool_use_id: "a1", content: "done", is_error: false, parent_tool_use_id: null },
      seq: 5,
      createdAt: 5000,
    } as never,
    assistantText(6, "調べました"),
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    next: screen.getByText("ここから未読").nextElementSibling?.textContent,
    groups: screen.getAllByRole("button", { name: /^● / }).map((button) => button.textContent),
  }).toEqual({
    scrolled: ["ここから未読"],
    next: "● ツールの結果",
    groups: ["● Agent()", "● ツールの結果"],
  });
});

it("URL に発言の番号があれば、最後の自分の発言ではなくその記録を画面の上端に出す", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 3 }), [
    userMessage(1, "調べて"),
    assistantText(2, "調べました"),
    userMessage(3, "続けて"),
  ]);

  await open(fixture, false, 2);

  expect(scrolled.map((element) => element.textContent)).toEqual(["•調べました"]);
});

it("既読の後にタスクの集合の記録しか無い会話を開くと、「ここから未読」を出さずに最後の自分の発言を画面の上端に出す", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 2 }), [
    userMessage(1, "調べて"),
    assistantText(2, "調べました"),
    { type: "background_tasks", payload: { tasks: [] }, seq: 3, createdAt: 3000 } as Event,
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    unread: screen.queryByText("ここから未読"),
  }).toEqual({ scrolled: ["調べて"], unread: null });
});

it("既読の後にサブエージェントの記録しか無い会話を開くと、「ここから未読」を出さずに最後の自分の発言を画面の上端に出す", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 2 }), [
    userMessage(1, "調べて"),
    {
      type: "tool_use",
      payload: { tool_use_id: "a1", name: "Agent", input: {}, parent_tool_use_id: null },
      seq: 2,
      createdAt: 2000,
    } as Event,
    {
      type: "assistant_text",
      payload: { text: "サブエージェントの発言", parent_tool_use_id: "a1" },
      seq: 3,
      createdAt: 3000,
    } as Event,
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    unread: screen.queryByText("ここから未読"),
  }).toEqual({ scrolled: ["調べて"], unread: null });
});

it("既読の後の最初の記録が空のファイルを作った差分の会話を開くと、まとまりの行の前に「ここから未読」を出して画面の上端に出す", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 2 }), [
    userMessage(1, "作って"),
    assistantText(2, "作ります"),
    {
      type: "diff",
      payload: {
        tool_use_id: "w1",
        path: "/project/empty.ts",
        change: "create",
        hunks: [],
        content: "",
        truncated: false,
      },
      seq: 3,
      createdAt: 3000,
    } as Event,
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    divider: screen.getByText("ここから未読").parentElement?.textContent,
  }).toEqual({ scrolled: ["ここから未読"], divider: "ここから未読● 差分 /project/empty.ts" });
});

it("既読の後の最初の記録が選択式の質問の会話を開くと、質問の前に「ここから未読」を出して画面の上端に出す", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 2, runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "前の回答"),
    question(3, ["30 分", "1 時間"]),
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    divider: screen.getByText("ここから未読").parentElement?.textContent,
  }).toEqual({
    scrolled: ["ここから未読"],
    divider:
      "ここから未読•Q1. 期限はどうしますか?A. 30 分B. 1 時間選択肢にない (自由に書く)選ぶと入力欄が開く質問をキャンセル",
  });
});

it("既読の後にサブエージェントの記録と答えを待つ許可の確認しか無い会話を開くと、許可の確認の欄の前に「ここから未読」を出して画面の上端に出す", async () => {
  const data = snapshot({ lastReadSeq: 2, runState: "waiting_permission" });
  data.pendingPermission = { requestId: "r1", seq: 4, toolName: "Bash", summary: "rm -rf dist" };
  const fixture = conversationFixture(data, [
    userMessage(1, "片付けて"),
    {
      type: "tool_use",
      payload: { tool_use_id: "a1", name: "Agent", input: {}, parent_tool_use_id: null },
      seq: 2,
      createdAt: 2000,
    } as Event,
    {
      type: "tool_use",
      payload: { tool_use_id: "b1", name: "Bash", input: {}, parent_tool_use_id: "a1" },
      seq: 3,
      createdAt: 3000,
    } as Event,
    {
      type: "permission_request",
      payload: { request_id: "r1", tool_name: "Bash", input: {} },
      seq: 4,
      createdAt: 4000,
    } as Event,
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    next: screen.getByText("ここから未読").parentElement?.parentElement?.nextElementSibling
      ?.textContent,
  }).toEqual({ scrolled: ["ここから未読"], next: "許可の確認: Bash(rm -rf dist)許可する拒否する" });
});

it("既読の後のサブエージェントの記録に答え済みの許可の確認がある会話を開くと、許可の確認ではなく許可の答えの前に「ここから未読」を出す", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 2 }), [
    userMessage(1, "片付けて"),
    {
      type: "tool_use",
      payload: { tool_use_id: "a1", name: "Agent", input: {}, parent_tool_use_id: null },
      seq: 2,
      createdAt: 2000,
    } as Event,
    {
      type: "tool_use",
      payload: { tool_use_id: "b1", name: "Bash", input: {}, parent_tool_use_id: "a1" },
      seq: 3,
      createdAt: 3000,
    } as Event,
    {
      type: "permission_request",
      payload: { request_id: "r1", tool_name: "Bash", input: {} },
      seq: 4,
      createdAt: 4000,
    } as Event,
    {
      type: "permission_decision",
      payload: { request_id: "r1", behavior: "allow" },
      seq: 5,
      createdAt: 5000,
    } as Event,
  ]);

  await open(fixture);

  expect({
    scrolled: scrolled.map((element) => element.textContent),
    next: screen.getByText("ここから未読").nextElementSibling?.textContent,
  }).toEqual({ scrolled: ["ここから未読"], next: "● ツールの結果" });
});

it("（US-050）作業中の会話で「止める」を押すと止める要求を送り、帯の「取り消す」で再開を送る", async () => {
  const fixture = conversationFixture(snapshot({ runState: "working" }), [
    userMessage(1, "実装して"),
  ]);
  await open(fixture, true);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "止める" }));
  });
  const bar = screen.getByRole("status", { name: "取り消しの帯" });
  await act(async () => {
    fireEvent.click(within(bar).getByRole("button", { name: "取り消す" }));
  });

  expect({
    stop: fixture.api.stop.mock.calls,
    text: bar.firstChild?.textContent,
    resume: fixture.api.resume.mock.calls,
    bar: screen.queryByRole("status", { name: "取り消しの帯" }),
  }).toEqual({
    stop: [["c1"]],
    text: "AI を止めました。作業は保存され、指示待ちになります",
    resume: [["c1"]],
    bar: null,
  });
});

it.each(["chat", "thread"] as const)(
  "（US-029）%s の会話で返事を送ってから帯の「取り消す」を押すと、送った返事の取り消しを送り、戻った文が入力欄に入る",
  async (kind) => {
    const data = snapshot({ kind });
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    fixture.api.retract.mockImplementationOnce(async () => {
      data.draft = { text: "直して", images: [], updatedAt: 200_000, updatedBy: "phone-tab" };
      return { draft: data.draft };
    });
    await open(fixture);
    fireEvent.change(replyBox(), { target: { value: "直して" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "送る" }));
      receiveDeliveredReply(fixture);
    });
    const bar = screen.getByRole("status", { name: "取り消しの帯" });
    const sent = fixture.api.send.mock.calls[0]?.[1].clientMessageId;

    await act(async () => {
      fireEvent.click(within(bar).getByRole("button", { name: "取り消す" }));
    });

    expect({
      text: bar.firstChild?.textContent,
      retracted: fixture.api.retract.mock.calls,
      reply: replyBox().value,
      bar: screen.queryByRole("status", { name: "取り消しの帯" }),
    }).toEqual({
      text: "送りました",
      retracted: [["c1", sent]],
      reply: "直して",
      bar: null,
    });
  },
);

it("返事を送ったあとに書き足した文は、取り消す前に書きかけとして保存し、戻した文の前に残る", async () => {
  const data = snapshot();
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  fixture.api.retract.mockImplementationOnce(async () => {
    const text = data.draft ? `${data.draft.text}\n\n直して` : "直して";
    data.draft = { text, images: [], updatedAt: 200_000, updatedBy: "phone-tab" };
    return { draft: data.draft };
  });
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "直して" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
    receiveDeliveredReply(fixture);
  });
  fireEvent.change(replyBox(), { target: { value: "書き足す" } });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
  });
  await act(async () => fixture.clock.advance(1000));

  expect({ reply: replyBox().value, server: data.draft?.text }).toEqual({
    reply: "書き足す\n\n直して",
    server: "書き足す\n\n直して",
  });
});

it("「取り消す」を押してから取り消しの応答が届くまでは、入力欄と「足す」「送る」を使えず、応答が届くと戻った文が入力欄に入って使えるようになる", async () => {
  const data = snapshot();
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  fixture.api.send.mockImplementationOnce(async () => {
    data.draft = null;
    data.conversation.runState = "working";
    return { result: "delivered", queueItem: null };
  });
  const save = fixture.api.saveDraft.getMockImplementation()!;
  let saved = () => {};
  let respond = () => {};
  fixture.api.retract.mockImplementationOnce(
    (_id, clientMessageId) =>
      new Promise((resolve) => {
        respond = () => {
          data.draft = {
            text: "書き足す\n\n直して",
            images: [],
            updatedAt: 200_000,
            updatedBy: clientMessageId,
          };
          resolve({ draft: structuredClone(data.draft) });
        };
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "直して" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
    receiveDeliveredReply(fixture);
  });
  fireEvent.change(replyBox(), { target: { value: "書き足す" } });
  fixture.api.saveDraft.mockImplementationOnce(
    (id, body) =>
      new Promise((resolve) => {
        saved = () => resolve(save(id, body));
      }),
  );
  const composer = () => ({
    reply: replyBox().value,
    disabled: (["足す", "送る"] as const).reduce(
      (all, name) => ({
        ...all,
        [name]: (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
      }),
      { 返事: replyBox().disabled },
    ),
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
  });
  const saving = composer();
  await act(async () => saved());
  const retracting = composer();
  await act(async () => respond());

  const locked = { 返事: true, 足す: true, 送る: true };
  expect({ saving, retracting, responded: composer() }).toEqual({
    saving: { reply: "書き足す", disabled: locked },
    retracting: { reply: "書き足す", disabled: locked },
    responded: {
      reply: "書き足す\n\n直して",
      disabled: { 返事: false, 足す: false, 送る: false },
    },
  });
});

it("まとめて選んだ画像を送り終える前に「取り消す」を押すと、まだ送り始めていない画像も送って書きかけに入れ、すべて届いてから書きかけを保存し、そのあとで取り消しを送る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  const calls: string[] = [];
  const save = fixture.api.saveDraft.getMockImplementation()!;
  fixture.api.saveDraft.mockImplementation((id, body) => {
    calls.push(`save:${body.text}:${body.images.join(",")}`);
    return save(id, body);
  });
  fixture.api.retract.mockImplementation(async () => {
    calls.push("retract");
    return { draft: null };
  });
  const uploaded = new Map<string, () => void>();
  fixture.api.upload.mockImplementation(
    (_id, file) =>
      new Promise((resolve) => {
        uploaded.set(file.name, () => resolve({ image: { id: `img-${file.name}` } }));
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "直して" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
    receiveDeliveredReply(fixture);
  });
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像"), {
      target: {
        files: [
          new File(["x"], "a.png", { type: "image/png" }),
          new File(["y"], "b.png", { type: "image/png" }),
        ],
      },
    });
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
  });
  await act(async () => uploaded.get("a.png")?.());
  const first = {
    uploads: fixture.api.upload.mock.calls.map(([, file]) => file.name),
    calls: [...calls],
  };
  await act(async () => uploaded.get("b.png")?.());

  expect({ first, calls }).toEqual({
    first: { uploads: ["a.png", "b.png"], calls: ["save::img-a.png"] },
    calls: ["save::img-a.png", "save::img-a.png,img-b.png", "retract"],
  });
});

it("「取り消す」を押してから取り消しの応答が届くまでは、届いていない指示の「取り消す」を使えず、押しても指示を取り消さずに取り消し中の案内を出し、応答が届くと押して取り消せる", async () => {
  const data = snapshot();
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  fixture.api.send.mockImplementationOnce(async () => {
    data.draft = null;
    data.queue = [
      {
        id: "q1",
        text: "ほかの端末の指示",
        images: [],
        position: 1,
        stockItemId: null,
        clientId: null,
        createdAt: 0,
      },
    ];
    return { result: "delivered", queueItem: null };
  });
  let respond = () => {};
  fixture.api.retract.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        respond = () => resolve({ draft: null });
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "直して" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
    receiveDeliveredReply(fixture);
  });
  const row = () =>
    within(screen.getByText("ほかの端末の指示").parentElement!).getByRole("button", {
      name: "取り消す",
    }) as HTMLButtonElement;

  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("status", { name: "取り消しの帯" })).getByRole("button", {
        name: "取り消す",
      }),
    );
    fireEvent.click(row());
  });
  const waiting = {
    disabled: row().disabled,
    message: screen.queryAllByRole("alert").map((alert) => alert.textContent),
    deleted: [...fixture.api.deleteQueue.mock.calls],
  };
  await act(async () => respond());
  await act(async () => fireEvent.click(row()));

  expect({ waiting, deleted: fixture.api.deleteQueue.mock.calls }).toEqual({
    waiting: {
      disabled: true,
      message: ["送った発言を取り消しています。入力欄は、取り消しの結果が出てから使えます"],
      deleted: [],
    },
    deleted: [["c1", "q1"]],
  });
});

it.each([
  {
    sheet: "スキル",
    opens: ["足す", "スキル"],
    control: () => screen.getByRole("button", { name: "/fix" }) as HTMLButtonElement,
    use: (control: HTMLButtonElement | HTMLInputElement) => fireEvent.click(control),
  },
  {
    sheet: "画像",
    opens: ["足す"],
    control: () => screen.getByLabelText("画像") as HTMLInputElement,
    use: (control: HTMLButtonElement | HTMLInputElement) =>
      fireEvent.change(control, {
        target: { files: [new File(["y"], "b.png", { type: "image/png" })] },
      }),
  },
])(
  "画像を送り終える前に「取り消す」を押すと、画像を待つあいだから、入力欄・「送る」・前から開いていたシート ($sheet) のどこからも書きかけを変えず、保存も画像の送信もせず、取り消しの応答が届くと戻った文だけが入力欄に入る",
  async ({ opens, control, use }) => {
    const data = snapshot();
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    fixture.api.commands.mockResolvedValue({
      commands: [{ name: "fix", description: "直す" }],
      loading: false,
    });
    let uploaded = () => {};
    fixture.api.upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          uploaded = () => resolve({ image: { id: "img" } });
        }),
    );
    let respond = () => {};
    fixture.api.retract.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          respond = () => {
            data.draft = { text: "直して", images: [], updatedAt: 200_000, updatedBy: "phone-tab" };
            resolve({ draft: structuredClone(data.draft) });
          };
        }),
    );
    await open(fixture);
    fireEvent.change(replyBox(), { target: { value: "直して" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "送る" }));
      receiveDeliveredReply(fixture);
    });
    fireEvent.click(screen.getByRole("button", { name: "足す" }));
    await act(async () => {
      fireEvent.change(screen.getByLabelText("画像"), {
        target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
      });
    });
    fireEvent.change(replyBox(), { target: { value: "書き足す" } });
    for (const name of opens)
      await act(async () => fireEvent.click(screen.getByRole("button", { name })));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
      fireEvent.click(screen.getByRole("button", { name: "送る" }));
    });
    const waiting = {
      返事: replyBox().disabled,
      足す: (screen.getByRole("button", { name: "足す" }) as HTMLButtonElement).disabled,
      送る: (screen.getByRole("button", { name: "送る" }) as HTMLButtonElement).disabled,
      シート: control().disabled,
    };
    await act(async () => use(control()));
    fireEvent.change(replyBox(), { target: { value: "書き換え" } });
    await act(async () => uploaded());
    const message = screen.queryAllByRole("alert").map((alert) => alert.textContent);
    await act(async () => respond());

    expect({
      waiting,
      message,
      sent: fixture.api.send.mock.calls.map(([, body]) => body.text),
      uploads: fixture.api.upload.mock.calls.length,
      saved: fixture.api.saveDraft.mock.calls.map(
        ([, body]) => `${body.text}|${body.images.join(",")}`,
      ),
      reply: replyBox().value,
    }).toEqual({
      waiting: { 返事: true, 足す: true, 送る: true, シート: true },
      message: ["送った発言を取り消しています。入力欄は、取り消しの結果が出てから使えます"],
      sent: ["直して"],
      uploads: 1,
      saved: ["書き足す|img"],
      reply: "直して",
    });
  },
);

it("返事を送ったあとに書き足した文を保存できないと、取り消しを送らずに「取り消せませんでした: 書きかけを保存できませんでした」を出し、書き足した文を入力欄に残して書けるように戻す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "直して" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
    receiveDeliveredReply(fixture);
  });
  fireEvent.change(replyBox(), { target: { value: "書き足す" } });
  fixture.api.saveDraft.mockRejectedValueOnce(new Error("サーバーにつながりません"));

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
  });

  expect({
    retracted: fixture.api.retract.mock.calls.length,
    message: screen.getByRole("alert").textContent,
    reply: replyBox().value,
    disabled: replyBox().disabled,
  }).toEqual({
    retracted: 0,
    message: "取り消せませんでした: 書きかけを保存できませんでした",
    reply: "書き足す",
    disabled: false,
  });
});

it.each([
  { case: "AI が作業中", patch: (data: Snapshot) => (data.conversation.runState = "working") },
  {
    case: "届く前の指示が残る",
    patch: (data: Snapshot) =>
      (data.queue = [
        {
          id: "q1",
          text: "預けた指示",
          images: [],
          position: 1,
          stockItemId: null,
          clientId: null,
          createdAt: 0,
        },
      ]),
  },
  {
    case: "裏の作業を待つ",
    patch: (data: Snapshot) =>
      (data.backgroundWait = {
        tasks: [{ kind: "subagent", alive: true, startedAt: 0, lastActivityAt: null }],
      }),
  },
])("$case ときに返事を送ると、取り消しの帯を出さない", async ({ patch }) => {
  const data = snapshot();
  patch(data);
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "続けて" } });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  expect({
    sent: fixture.api.send.mock.calls.length,
    bar: screen.queryByRole("status", { name: "取り消しの帯" }),
  }).toEqual({ sent: 1, bar: null });
});

it("送った返事が預けられたと応答が届くと、取り消しの帯を消す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  let queued = () => {};
  fixture.api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        queued = () =>
          resolve({
            result: "queued",
            queueItem: {
              id: "q1",
              text: "続けて",
              images: [],
              position: 1,
              stockItemId: null,
              clientId: null,
              createdAt: 0,
            },
          });
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "続けて" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  const button = within(screen.getByRole("status", { name: "取り消しの帯" })).getByRole("button", {
    name: "取り消す",
  }) as HTMLButtonElement;
  const before = button.disabled;

  await act(async () => queued());

  expect({ before, after: screen.queryByRole("status", { name: "取り消しの帯" }) }).toEqual({
    before: true,
    after: null,
  });
});

it("返事の取り消しの帯は、送った返事の記録が届いても残り、AI の最初の記録が届くと消える", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "直して" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  await act(async () => receiveDeliveredReply(fixture));
  const shown = screen.getByRole("status", { name: "取り消しの帯" }).firstChild?.textContent;

  await act(async () => fixture.stores.get("c1")!.receiveEvent(assistantText(3, "見ます")));

  expect({ shown, after: screen.queryByRole("status", { name: "取り消しの帯" }) }).toEqual({
    shown: "送りました",
    after: null,
  });
});

it("取り消しの記録が届くと、取り消した返事を会話に出さない", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "始めて"),
    assistantText(2, "了解しました"),
    userMessage(3, "取り消す返事"),
  ]);
  await open(fixture);
  const before = screen.queryByText("取り消す返事")?.textContent ?? null;

  await act(async () =>
    fixture.stores.get("c1")!.receiveEvent({
      type: "retracted",
      payload: { seq: 3, client_id: "reply-1" },
      seq: 4,
      createdAt: 4000,
    }),
  );

  expect({ before, after: screen.queryByText("取り消す返事") }).toEqual({
    before: "取り消す返事",
    after: null,
  });
});

it("止める要求が失敗すると、取り消しの帯を消して「AI を止められませんでした: <サーバーの文>」を出す", async () => {
  const fixture = conversationFixture(snapshot({ runState: "working" }), [
    userMessage(1, "実装して"),
  ]);
  fixture.api.stop.mockRejectedValueOnce(
    new ConversationApiError(503, "runner_unavailable", "ランナーにつながりません"),
  );
  await open(fixture, true);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "止める" }));
  });

  expect({
    bar: screen.queryByRole("status", { name: "取り消しの帯" }),
    message: screen.getByRole("alert").textContent,
  }).toEqual({ bar: null, message: "AI を止められませんでした: ランナーにつながりません" });
});

it("画面が隠れているあいだに止める要求が失敗すると、画面がまた見えたときに失敗の文を出し、そこから 3 秒で消す", async () => {
  const fixture = conversationFixture(snapshot({ runState: "working" }), [
    userMessage(1, "実装して"),
  ]);
  let fail = () => {};
  fixture.api.stop.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () =>
          reject(new ConversationApiError(503, "runner_unavailable", "ランナーにつながりません"));
      }),
  );
  await open(fixture, true);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "止める" }));
  });
  act(() => fixture.setVisible(false));
  await act(async () => fail());
  act(() => fixture.clock.advance(3500));

  act(() => fixture.setVisible(true));
  const shown = screen.getByRole("alert").textContent;
  act(() => fixture.clock.advance(2999));
  const before = screen.getByRole("alert").textContent;
  act(() => fixture.clock.advance(1));

  expect({ shown, before, after: screen.queryByRole("alert") }).toEqual({
    shown: "AI を止められませんでした: ランナーにつながりません",
    before: "AI を止められませんでした: ランナーにつながりません",
    after: null,
  });
});

it("会話を開いたままページを離れると、読んだところを保存し、画面を外したときに同じ保存を送り直さない", async () => {
  const fixture = conversationFixture(snapshot({ lastReadSeq: 1 }), [userMessage(1, "始めて")]);
  await open(fixture);
  await act(async () => fixture.stores.get("c1")!.receiveEvent(assistantText(2, "続きです")));

  const read = vi.mocked(fixture.services.recap.read).mock.calls;

  act(() => fixture.pagehide());
  const hidden = [...read];
  cleanup();

  expect({ hidden, left: read }).toEqual({
    hidden: [
      ["c1", { readSeq: 1 }, false],
      ["c1", { readSeq: 2 }, true],
    ],
    left: [
      ["c1", { readSeq: 1 }, false],
      ["c1", { readSeq: 2 }, true],
    ],
  });
});

it("（US-057）PC で書きかけた入力は、スマホで同じ会話を開くと入力欄に残っている", async () => {
  const data = snapshot();
  data.draft = { text: "PC で書いた続き", images: [], updatedAt: 50_000, updatedBy: "pc-tab" };
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);

  await open(fixture);

  expect(screen.getByRole("textbox", { name: "返事" })).toHaveValue("PC で書いた続き");
});

it("選択肢の名前に推奨と書いてあれば推奨の印を重ねず、説明だけに書いてあれば印を付け、非推奨は推奨とみなさない", async () => {
  const asked = question(2, [
    "各行に出す (Recommended)",
    "並びの最後に 1 つだけ",
    "古いやり方",
  ]) as {
    payload: { questions: { options: { label: string; description: string }[] }[] };
  };
  asked.payload.questions[0]!.options[1]!.description = "推奨";
  asked.payload.questions[0]!.options[2]!.description = "非推奨";
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "決めて"),
    asked as never,
  ]);
  await open(fixture);

  expect(
    within(screen.getByRole("group", { name: "Q1" }))
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual([
    "A. 各行に出す (Recommended)",
    "B. 並びの最後に 1 つだけ 推奨推奨",
    "C. 古いやり方非推奨",
    "選択肢にない (自由に書く)選ぶと入力欄が開く",
  ]);
});

it("（US-029）スマホの質問の選択肢の行に記号・名前・説明と推奨の印が出て、選択肢にない場合は入力欄に書ける", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    {
      type: "question",
      payload: {
        request_id: "q2",
        questions: [
          {
            question: "期限はどうしますか?",
            header: "期限",
            multi_select: false,
            options: [
              { label: "30 分", description: "短く切る", recommended: true },
              { label: "1 時間", description: "長めに待つ" },
            ],
          },
        ],
      },
      seq: 2,
      createdAt: 2000,
    } as never,
  ]);
  await open(fixture);

  const group = screen.getByRole("group", { name: "Q1" });
  const band = group.closest(".border-l-2");
  expect({
    band,
    send: screen.queryByRole("button", { name: /回答をまとめて送る/ }),
    cancelInBand: band?.contains(screen.getByRole("button", { name: "質問をキャンセル" })) ?? false,
  }).toEqual({ band: null, send: null, cancelInBand: false });
  const buttons = within(group).getAllByRole("button");
  expect(
    buttons.map((button) => ({
      text: button.textContent,
      pressed: button.getAttribute("aria-pressed"),
      height: button.className.includes("min-h-[44px]"),
    })),
  ).toEqual([
    { text: "A. 30 分 推奨短く切る", pressed: "false", height: true },
    { text: "B. 1 時間長めに待つ", pressed: "false", height: true },
    { text: "選択肢にない (自由に書く)選ぶと入力欄が開く", pressed: null, height: true },
  ]);
  expect(screen.queryByRole("textbox", { name: "Q1 に自由に答える" })).toBeNull();
  expect(screen.queryByRole("button", { name: "確定" })).toBeNull();
  await act(async () => fireEvent.click(buttons[2]!));
  expect(screen.getByRole("textbox", { name: "Q1 に自由に答える" })).toBeVisible();
  expect({
    height: screen.getByRole("button", { name: "確定" }).className.includes("min-h-[44px]"),
    accent: screen.getByRole("button", { name: "確定" }).className.includes("text-accent"),
    bold: screen.getByRole("button", { name: "確定" }).className.includes("font-bold"),
  }).toEqual({ height: true, accent: true, bold: true });
});

it("（US-029）スマホの質問の行は、区切りの無い長い名前と説明を折り返す", async () => {
  const long = `https://example.com/${"a".repeat(200)}`;
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    {
      type: "question",
      payload: {
        request_id: "q-long",
        questions: [
          {
            question: long,
            header: "期限",
            multi_select: false,
            options: [{ label: long.slice(0, 100), description: long }],
          },
        ],
      },
      seq: 2,
      createdAt: 2000,
    } as never,
  ]);
  await open(fixture);

  const group = screen.getByRole("group", { name: "Q1" });
  const [choice] = within(group).getAllByRole("button");
  const [row, name, description] = [...choice!.querySelectorAll("span")];
  expect({
    question: group.querySelector("p")!.className.includes("break-words"),
    row: row!.className.includes("min-w-0") && row!.className.includes("break-words"),
    name: name!.className.includes("break-words"),
    description: description!.className.includes("break-words"),
  }).toEqual({ question: true, row: true, name: true, description: true });

  await act(async () =>
    fixture.stores.get("c1")!.receiveEvent({
      type: "answer",
      payload: {
        request_id: "q-long",
        answers: { "0": { choices: [], text: long } },
        as_message: false,
      },
      seq: 3,
      createdAt: 3000,
    } as never),
  );
  const answer = [...screen.getByRole("group", { name: "Q1" }).querySelectorAll("p")].find((p) =>
    p.textContent?.includes("あなたの回答"),
  )!;
  expect(answer.className).toContain("break-words");
});

it.each([
  {
    labels: ["30 分", "1 時間"],
    label: "選択肢にない (自由に書く)",
    pattern: /選択肢にない \(自由に書く\)/,
    guide: "選ぶと入力欄が開く",
    input: "Q1 に自由に答える",
  },
  {
    labels: [],
    label: "回答を書く",
    pattern: /^回答を書く/,
    guide: "入力欄が開く",
    input: "Q1 への回答",
  },
])(
  "（US-016）スマホの $label の行の説明は、入力欄に書いた文に合わせて変わり、改行は空白にして全文を出し、空白だけなら案内のままになる",
  async ({ labels, pattern, guide, input: inputName }) => {
    const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
      userMessage(1, "期限を決めて"),
      question(2, labels),
    ]);
    await open(fixture);
    const group = screen.getByRole("group", { name: "Q1" });
    if (labels.length) {
      await act(async () => {
        fireEvent.click(within(group).getByRole("button", { name: pattern }));
      });
    }
    const input = screen.getByRole("textbox", { name: inputName });
    const row = () => within(group).getByRole("button", { name: pattern });
    const description = () =>
      [...row().querySelectorAll("span")].find((span) => span.className.includes("text-muted"))!;
    const long = "あ".repeat(200);
    fireEvent.change(input, { target: { value: `  一行目\n二行目\r\n${long}  ` } });
    expect({
      text: description().textContent,
      descriptionWrap: description().className.includes("break-words"),
      rowWrap: [...row().querySelectorAll("span")].some(
        (span) => span.className.includes("min-w-0") && span.className.includes("break-words"),
      ),
    }).toEqual({
      text: `一行目 二行目 ${long}`,
      descriptionWrap: true,
      rowWrap: true,
    });
    fireEvent.change(input, { target: { value: " \n " } });
    expect(description().textContent).toBe(guide);
    fixture.api.saveAnswers.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.change(input, { target: { value: "在庫から引く" } });
    await act(async () => fixture.clock.advance(500));
    expect({
      text: description().textContent,
      input: (input as HTMLTextAreaElement).value,
    }).toEqual({ text: "在庫から引く", input: "在庫から引く" });
  },
);

it("（US-057）PC で AI の質問に答えると、スマホでもその質問は回答済みになり、選んだ選択肢に印が付く", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    question(2, ["30 分", "1 時間"]),
  ]);
  await open(fixture);

  await act(async () =>
    fixture.stores.get("c1")!.receiveEvent({
      type: "answer",
      payload: {
        request_id: "q2",
        answers: { "0": { choices: ["1 時間"], text: null } },
        as_message: false,
      },
      seq: 3,
      createdAt: 3000,
    } as never),
  );

  const frame = screen.getByRole("group", { name: "Q1" });
  expect({
    answered: screen.getByText("回答済み").textContent,
    options: within(frame)
      .getAllByRole("button")
      .map((button) => ({
        label: button.textContent,
        pressed: button.getAttribute("aria-pressed"),
        disabled: (button as HTMLButtonElement).disabled,
      })),
  }).toEqual({
    answered: "回答済み",
    options: [
      { label: "A. 30 分", pressed: "false", disabled: true },
      { label: "✓ B. 1 時間", pressed: "true", disabled: true },
    ],
  });
});

describe("スマホの質問と選択肢の画像", () => {
  const askedQuestion = (): Event =>
    ({
      type: "question",
      seq: 2,
      createdAt: 2000,
      payload: {
        request_id: "q-images",
        source: "ask_developer",
        questions: [
          {
            question: "戻す方法は?",
            header: "",
            multi_select: false,
            images: ["/tmp/phone-question.png", "data:image/png;base64,AAAA"],
            options: [
              { label: "A", description: "案 A の説明", images: ["docs/phone-a.png"] },
              { label: "B", description: "案 B の説明", images: ["/tmp/phone-b.png"] },
              { label: "C", description: "   ", images: ["/tmp/phone-c.png"] },
            ],
          },
        ],
      },
    }) as never;

  it("質問全体と選択肢の画像を質問の文の下と選択肢の説明の下に高さ 4rem で並べ、選択肢の画像を押すとその問いの選択肢の画像すべてを説明文つきで押した画像からビューアに開き、質問全体の画像は説明文なしで開き、選択肢は選ばない", async () => {
    const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
      userMessage(1, "決めて"),
      askedQuestion(),
    ]);
    const navigation = await openTracked(fixture);
    const group = screen.getByRole("group", { name: "Q1" });
    const questionImage = within(group).getByRole("button", { name: "質問の画像 1 / 1" });
    const optionImage = within(group).getByRole("button", { name: "案 A の画像 1 / 1" });
    const optionBImage = within(group).getByRole("button", { name: "案 B の画像 1 / 1" });
    const optionButton = () =>
      within(group)
        .getAllByRole("button")
        .find(
          (button) =>
            button.getAttribute("aria-pressed") !== null && button.textContent?.includes("A. A"),
        )!;
    expect({
      questionHeight: getComputedStyle(questionImage).height,
      questionMinWidth: getComputedStyle(questionImage).minWidth,
      questionImage: questionImage.querySelector("img")?.getAttribute("src"),
      questionImages: within(group).queryAllByRole("button", { name: /^質問の画像/ }).length,
      optionImage: optionImage.querySelector("img")?.getAttribute("src"),
      optionImageHeight: getComputedStyle(optionImage).height,
      optionImages: within(group).queryAllByRole("button", { name: /^案 [A-Z] の画像/ }).length,
      optionButtonHasImage: optionButton().contains(optionImage),
      optionInsideImage: optionImage.contains(optionButton()),
    }).toEqual({
      questionHeight: "4rem",
      questionMinWidth: "44px",
      questionImage: "/api/local-images?path=%2Ftmp%2Fphone-question.png",
      questionImages: 1,
      optionImage: "/api/conversations/c1/files/image?path=docs%2Fphone-a.png",
      optionImageHeight: "4rem",
      optionImages: 3,
      optionButtonHasImage: false,
      optionInsideImage: false,
    });

    const optionViewer = {
      images: [
        {
          url: "/api/conversations/c1/files/image?path=docs%2Fphone-a.png",
          alt: "案 A の画像 1 / 1",
          description: "案 A の説明",
        },
        {
          url: "/api/local-images?path=%2Ftmp%2Fphone-b.png",
          alt: "案 B の画像 1 / 1",
          description: "案 B の説明",
        },
        {
          url: "/api/local-images?path=%2Ftmp%2Fphone-c.png",
          alt: "案 C の画像 1 / 1",
        },
      ],
      index: 0,
    };
    fireEvent.click(optionImage);
    expect({
      viewer: navigation.viewer(),
      pressed: optionButton().getAttribute("aria-pressed"),
      saved: fixture.api.saveAnswers.mock.calls,
    }).toEqual({
      viewer: optionViewer,
      pressed: "false",
      saved: [],
    });

    fireEvent.click(optionBImage);
    expect(navigation.viewer()).toEqual({ ...optionViewer, index: 1 });

    fireEvent.click(questionImage);
    expect(navigation.viewer()).toEqual({
      images: [
        {
          url: "/api/local-images?path=%2Ftmp%2Fphone-question.png",
          alt: "質問の画像 1 / 1",
        },
      ],
      index: 0,
    });
    act(() => navigation.closeViewer());

    await act(async () => {
      fireEvent.click(optionButton());
    });
    expect({
      pressed: optionButton().getAttribute("aria-pressed"),
      saved: fixture.api.saveAnswers.mock.calls,
    }).toEqual({
      pressed: "true",
      saved: [["c1", 2, { "0": { choices: ["A"], text: null } }]],
    });
  });

  it("（US-016）スマホで選択肢の画像を押すと、その問いの選択肢の画像が選択肢の順に並んでビューアに開き、前後のボタンで画像と説明が替わり、説明が無い選択肢と質問全体の画像では説明を出さない", async () => {
    const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
      userMessage(1, "決めて"),
      {
        type: "question",
        seq: 2,
        createdAt: 2000,
        payload: {
          request_id: "q-viewer",
          source: "ask_developer",
          questions: [
            {
              question: "戻す方法は?",
              header: "",
              multi_select: false,
              images: ["/tmp/phone-question.png"],
              options: [
                {
                  label: "A",
                  description: "案 A の説明",
                  recommended: true,
                  images: ["/tmp/phone-a.png"],
                },
                { label: "B", description: "", images: ["/tmp/phone-b.png"] },
              ],
            },
          ],
        },
      } as never,
    ]);
    const { services } = appServices("/conversations/c1", {}, fixture);
    await openPhone(services);
    fireEvent.click(await screen.findByRole("button", { name: "案 A の画像 1 / 1" }));
    const viewer = screen.getByRole("dialog", { name: "画像のビューア" });
    const step = (name: string) =>
      within(viewer).getByRole("button", { name }) as HTMLButtonElement;
    const shown = () => ({
      title: within(viewer).getByRole("heading").textContent,
      text: viewer.textContent,
    });
    const size = (name: string) =>
      ["h-11", "w-11"].filter((token) => step(name).className.split(" ").includes(token));
    const opened = {
      ...shown(),
      previous: step("前の画像").disabled,
      next: step("次の画像").disabled,
      buttonSize: {
        previous: size("前の画像"),
        next: size("次の画像"),
      },
    };
    fireEvent.click(step("次の画像"));
    const second = shown();
    fireEvent.click(step("前の画像"));
    const back = shown();
    fireEvent.click(within(viewer).getByRole("button", { name: "閉じる" }));
    const group = screen.getByRole("group", { name: "Q1" });
    fireEvent.click(within(group).getByRole("button", { name: "質問の画像 1 / 1" }));
    const questionViewer = screen.getByRole("dialog", { name: "画像のビューア" });
    const question = {
      title: within(questionViewer).getByRole("heading").textContent,
      text: questionViewer.textContent,
      stepButtons: within(questionViewer).queryAllByRole("button", {
        name: /^(前|次)の画像$/,
      }).length,
    };

    expect({ opened, second, back, question }).toEqual({
      opened: {
        title: "画像 1 / 2",
        text: "画像 1 / 2閉じる案 A の説明",
        previous: true,
        next: false,
        buttonSize: {
          previous: ["h-11", "w-11"],
          next: ["h-11", "w-11"],
        },
      },
      second: { title: "画像 2 / 2", text: "画像 2 / 2閉じる" },
      back: { title: "画像 1 / 2", text: "画像 1 / 2閉じる案 A の説明" },
      question: {
        title: "画像 1 / 1",
        text: "画像 1 / 1閉じる",
        stepButtons: 0,
      },
    });
  });

  it("質問と選択肢の画像に無いファイルや外部の動画を渡されると枠に文を出し、押してもビューアを開かず、ローカルの動画は自動で繰り返し再生する", async () => {
    const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
      userMessage(1, "決めて"),
      {
        type: "question",
        seq: 2,
        createdAt: 2000,
        payload: {
          request_id: "q-images-broken",
          source: "ask_developer",
          questions: [
            {
              question: "戻す方法は?",
              header: "",
              multi_select: false,
              images: ["/tmp/phone-missing.png"],
              options: [
                {
                  label: "A",
                  description: "案 A の説明",
                  images: ["https://example.com/phone-video.webm", "/tmp/phone-movie.webm"],
                },
              ],
            },
          ],
        },
      } as never,
    ]);
    const navigation = await openTracked(fixture);
    const group = screen.getByRole("group", { name: "Q1" });
    const missing = within(group).getByRole("button", { name: "質問の画像 1 / 1" });
    fireEvent.error(missing.querySelector("img")!);
    const external = within(group).getByRole("button", { name: "案 A の画像 1 / 2" });
    const local = within(group).getByRole("button", { name: "案 A の画像 2 / 2" });
    const video = local.querySelector("video")!;
    expect({
      missing: missing.textContent,
      external: external.textContent,
      externalVideo: external.querySelector("video"),
      localVideo: {
        src: video.getAttribute("src"),
        autoplay: video.autoplay,
        loop: video.loop,
        muted: video.muted,
        controls: video.controls,
        playsInline: video.playsInline,
      },
    }).toEqual({
      missing: "画像が見つかりません",
      external: "外部の動画は再生できません",
      externalVideo: null,
      localVideo: {
        src: "/api/local-images?path=%2Ftmp%2Fphone-movie.webm",
        autoplay: true,
        loop: true,
        muted: true,
        controls: false,
        playsInline: true,
      },
    });

    fireEvent.click(missing);
    fireEvent.click(external);
    expect(navigation.viewer()).toBeNull();
  });
});

describe("スマホの自由回答の画像", () => {
  const answerQuestion = (source?: "ask_developer"): Event =>
    ({
      type: "question",
      payload: {
        request_id: "q-answer",
        ...(source ? { source } : {}),
        questions: [
          {
            question: "期限はどうしますか?",
            header: "期限",
            multi_select: false,
            options: [{ label: "30 分", description: "短く切る" }],
          },
        ],
      },
      seq: 2,
      createdAt: 2000,
    }) as Event;
  const png = (name = "a.png") => new File(["image"], name, { type: "image/png" });
  const thumbnails = () =>
    within(screen.getByRole("list", { name: "添えた画像" }))
      .getAllByRole("listitem")
      .map((item) => ({
        text: item.textContent,
        src: item.querySelector("img")?.getAttribute("src") ?? null,
      }));
  const openFree = async (source: "ask_developer" | undefined) => {
    const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
      userMessage(1, "期限を決めて"),
      answerQuestion(source),
    ]);
    const navigation = await openTracked(fixture);
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("group", { name: "Q1" })).getByRole("button", {
          name: /選択肢にない \(自由に書く\)/,
        }),
      ),
    );
    return { fixture, navigation };
  };
  const imageInput = () => screen.getByLabelText("Q1 の回答の画像") as HTMLInputElement;

  it("（US-016）ask_developer の質問では「+」から画像を添え、画像だけの回答を送ると送った回答の画像があなたのまとまりに並ぶ", async () => {
    const { fixture, navigation } = await openFree("ask_developer");
    fixture.api.upload.mockImplementation(async () => ({ image: { id: "img-a" } }));
    const add = screen.getByRole("button", { name: "画像を足す" }) as HTMLButtonElement;
    expect(add.className).toContain("min-w-11");
    const click = vi.spyOn(imageInput(), "click").mockImplementation(() => {});
    fireEvent.click(add);
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();

    await act(async () => {
      fireEvent.change(imageInput(), { target: { files: [png()] } });
    });
    await vi.waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "添えた画像 1" })
          .querySelector("img")
          ?.getAttribute("src"),
      ).toBe("/api/conversations/c1/images/img-a"),
    );
    expect(fixture.api.saveAnswers).toHaveBeenLastCalledWith("c1", 2, {
      "0": { choices: [], text: null, images: ["img-a"] },
    });
    expect(screen.queryByRole("button", { name: /回答をまとめて送る/ })).toBeNull();
    expect(screen.queryByText(/答えていない質問が/)).toBeNull();
    const confirm = screen.getByRole("button", { name: "確定" });
    expect({
      height: confirm.className.includes("min-h-[44px]"),
      accent: confirm.className.includes("text-accent"),
      bold: confirm.className.includes("font-bold"),
    }).toEqual({ height: true, accent: true, bold: true });

    await act(async () => {
      fireEvent.click(confirm);
    });
    expect(fixture.api.sendAnswers).toHaveBeenCalledWith("c1", {
      confirmUnanswered: true,
      questionSeq: 2,
      confirmedAnswers: { "0": { choices: [], text: null, images: ["img-a"] } },
    });

    await act(async () =>
      fixture.stores.get("c1")!.receiveEvent({
        type: "answer",
        payload: {
          request_id: "q-answer",
          answers: { "0": { choices: [], text: null, images: ["img-a"] } },
          as_message: false,
        },
        seq: 3,
        createdAt: 3000,
      } as never),
    );
    const sent = screen.getByRole("button", { name: "画像 1 / 1" });
    expect(sent).toBeVisible();
    fireEvent.click(sent);
    expect(navigation.viewer()).toEqual({
      images: [{ url: "/api/conversations/c1/images/img-a", alt: "画像 1 / 1" }],
      index: 0,
    });
    expect(
      within(screen.getByRole("group", { name: "Q1" })).queryByRole("button", {
        name: "添えた画像 1",
      }),
    ).toBeNull();
  });

  it("ネイティブの質問の自由回答では「+」のボタンを出さず、画像を添えられない", async () => {
    await openFree(undefined);
    expect({
      add: screen.queryByRole("button", { name: "画像を足す" }),
      input: screen.queryByLabelText("Q1 の回答の画像"),
    }).toEqual({ add: null, input: null });
  });

  it("画像の形式・大きさ・1 問の枚数の上限を超えた画像は添えず、文を出す", async () => {
    const { fixture } = await openFree("ask_developer");
    let uploads = 0;
    fixture.api.upload.mockImplementation(async () => ({ image: { id: `img-${++uploads}` } }));
    await act(async () => {
      fireEvent.change(imageInput(), {
        target: { files: [new File(["x"], "a.txt", { type: "text/plain" })] },
      });
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです",
    );
    expect(screen.queryByRole("list", { name: "添えた画像" })).toBeNull();

    await act(async () => {
      fireEvent.change(imageInput(), {
        target: {
          files: [
            new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" }),
          ],
        },
      });
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです",
    );

    await act(async () => {
      fireEvent.change(imageInput(), {
        target: { files: Array.from({ length: 20 }, (_, index) => png(`a${index}.png`)) },
      });
    });
    await vi.waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^添えた画像 \d+$/ })).toHaveLength(20),
    );
    await act(async () => {
      fireEvent.change(imageInput(), { target: { files: [png("21.png")] } });
    });
    expect(screen.getByRole("alert").textContent).toBe("画像は 1 問に 20 枚までです");
    expect(screen.getAllByRole("button", { name: /^添えた画像 \d+$/ })).toHaveLength(20);
  });

  it("画像を上げているあいだは「読み込み中」を出し、上げられなかった画像の枠は消して理由を出す", async () => {
    const { fixture } = await openFree("ask_developer");
    const pending = new Map<string, { done: () => void; fail: () => void }>();
    fixture.api.upload.mockImplementation(
      (_id, file) =>
        new Promise((resolve, reject) => {
          pending.set(file.name, {
            done: () => resolve({ image: { id: file.name.replace(".png", "") } }),
            fail: () => reject(new Error("画像が大きすぎます")),
          });
        }),
    );
    await act(async () => {
      fireEvent.change(imageInput(), { target: { files: [png("a.png"), png("b.png")] } });
    });
    const uploading = screen.getAllByText("読み込み中").length;
    await act(async () => pending.get("a.png")!.done());
    const half = thumbnails().map(({ text, src }) => ({ text, src }));
    await act(async () => pending.get("b.png")!.fail());
    expect({
      uploading,
      half,
      done: thumbnails(),
      message: screen.getByRole("alert").textContent,
    }).toEqual({
      uploading: 2,
      half: [
        { text: "1", src: "/api/conversations/c1/images/a" },
        { text: "読み込み中", src: null },
      ],
      done: [{ text: "1", src: "/api/conversations/c1/images/a" }],
      message: "画像が大きすぎます",
    });
  });

  it("画像を上げているあいだに確定を押すと、上げ終わるのを待ってから保存して送る", async () => {
    const { fixture } = await openFree("ask_developer");
    let uploaded = () => {};
    fixture.api.upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          uploaded = () => resolve({ image: { id: "img-a" } });
        }),
    );
    await act(async () => {
      fireEvent.change(imageInput(), { target: { files: [png()] } });
    });
    const sending = fireEvent.click(screen.getByRole("button", { name: "確定" }));
    expect({
      sending,
      disabled: (screen.getByRole("button", { name: "確定" }) as HTMLButtonElement).disabled,
      saves: fixture.api.saveAnswers.mock.calls,
      sends: fixture.api.sendAnswers.mock.calls,
    }).toEqual({
      sending: true,
      disabled: true,
      saves: [],
      sends: [],
    });
    await act(async () => uploaded());
    await vi.waitFor(() =>
      expect(fixture.api.sendAnswers).toHaveBeenCalledWith("c1", {
        confirmUnanswered: true,
        questionSeq: 2,
        confirmedAnswers: { "0": { choices: [], text: null, images: ["img-a"] } },
      }),
    );
    expect({
      saves: fixture.api.saveAnswers.mock.calls,
      sends: fixture.api.sendAnswers.mock.calls.length,
    }).toEqual({
      saves: [["c1", 2, { "0": { choices: [], text: null, images: ["img-a"] } }]],
      sends: 1,
    });
  });

  it("添えた画像の「×」で外すと、すぐに送る前の回答に保存して番号を振り直す", async () => {
    const data = snapshot({ runState: "waiting_answer" });
    data.pendingAnswers = {
      questionSeq: 2,
      answers: { "0": { choices: [], text: null, images: ["img-a", "img-b"] } },
    };
    const fixture = conversationFixture(data, [
      userMessage(1, "期限を決めて"),
      answerQuestion("ask_developer"),
    ]);
    const navigation = await openTracked(fixture);
    expect(thumbnails()).toEqual([
      { text: "1", src: "/api/conversations/c1/images/img-a" },
      { text: "2", src: "/api/conversations/c1/images/img-b" },
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "画像 1 を外す" }));
    });
    expect({
      thumbnails: thumbnails(),
      saved: fixture.api.saveAnswers.mock.lastCall,
    }).toEqual({
      thumbnails: [{ text: "1", src: "/api/conversations/c1/images/img-b" }],
      saved: ["c1", 2, { "0": { choices: [], text: null, images: ["img-b"] } }],
    });
    fireEvent.click(screen.getByRole("button", { name: "添えた画像 1" }));
    expect(navigation.viewer()).toEqual({
      images: [{ url: "/api/conversations/c1/images/img-b", alt: "画像 1 / 1" }],
      index: 0,
    });
  });
});

it("開いている会話の書きかけがほかの端末で変わったと届くと、保存していない編集が無ければ入力欄を置き換えて「別の端末で書いた内容に置き換わりました」を出す", async () => {
  const data = snapshot();
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  await open(fixture);
  data.draft = { text: "PC で書き換えた", images: [], updatedAt: 200_000, updatedBy: "pc-tab" };

  await act(async () =>
    fixture.stores.get("c1")!.receive({
      type: "changed",
      topic: "conversation:c1",
      seq: 0,
      payload: { parts: ["draft"] },
    } as never),
  );

  expect({ text: replyBox().value, notice: screen.getByRole("alert").textContent }).toEqual({
    text: "PC で書き換えた",
    notice: "別の端末で書いた内容に置き換わりました",
  });
});

it("閉じているあいだにほかの端末で書きかけが変わった会話を開き直すと、入力欄はその書きかけになり、置き換えの知らせは出さない", async () => {
  const data = snapshot();
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  await open(fixture);
  cleanup();
  data.draft = { text: "PC で書き換えた", images: [], updatedAt: 200_000, updatedBy: "pc-tab" };

  await open(fixture);

  expect({ text: replyBox().value, notice: screen.queryByRole("alert") }).toEqual({
    text: "PC で書き換えた",
    notice: null,
  });
});

it("（US-029）送信の途中に通信が切れると、書いた内容が未送信として残り、開き直してもつながってから送れる", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  fireEvent.change(screen.getByRole("textbox", { name: "返事" }), {
    target: { value: "期限は 30 分で" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  const kept = {
    text: (screen.getByRole("textbox", { name: "返事" }) as HTMLTextAreaElement).value,
    notice: screen.getAllByRole("alert").map((alert) => alert.textContent),
  };
  cleanup();
  fixture.forgetStores();

  await open(fixture);
  const restored = {
    text: (screen.getByRole("textbox", { name: "返事" }) as HTMLTextAreaElement).value,
    notice: screen.getByRole("alert").textContent,
  };
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  expect({
    kept,
    restored,
    sent: fixture.api.send.mock.calls.map(([, body]) => body.text),
    after: (screen.getByRole("textbox", { name: "返事" }) as HTMLTextAreaElement).value,
    stored: fixture.services.unsent.get("c1"),
  }).toEqual({
    kept: {
      text: "期限は 30 分で",
      notice: ["送れませんでした: Failed to fetch", "未送信: Failed to fetch"],
    },
    restored: { text: "期限は 30 分で", notice: "未送信: Failed to fetch" },
    sent: ["期限は 30 分で", "期限は 30 分で"],
    after: "",
    stored: null,
  });
});

it("送信に失敗した返事は、文を変えずに送り直すと同じ送信の識別子で、直してから送ると新しい識別子で送る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "A" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  fireEvent.change(replyBox(), { target: { value: "B に直した" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  expect(fixture.api.send.mock.calls.map(([, body]) => [body.text, body.clientMessageId])).toEqual([
    ["A", "id-2"],
    ["A", "id-2"],
    ["B に直した", "id-3"],
  ]);
});

it("送信に失敗した返事に画像を足して送り直すと、新しい送信の識別子で送る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "A" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像"), {
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  expect(
    fixture.api.send.mock.calls.map(([, body]) => [body.text, body.images, body.clientMessageId]),
  ).toEqual([
    ["A", [], "id-2"],
    ["A", ["img"], "id-3"],
  ]);
});

it("送信に失敗した返事から縮小の「×」で画像を外して送り直すと、残りの画像を新しい送信の識別子で送る", async () => {
  const fixture = conversationFixture(withDraft("A", ["a", "b"]), [userMessage(1, "始めて")]);
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "画像 1 を外す" }));
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  expect(
    fixture.api.send.mock.calls.map(([, body]) => [body.text, body.images, body.clientMessageId]),
  ).toEqual([
    ["A", ["a", "b"], "id-2"],
    ["A", ["b"], "id-3"],
  ]);
});

it("送信の応答を待つあいだに画像を足して送信が失敗すると、開き直したときに入力欄の下に「未送信」と「画像は添え直してください」を出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  let fail = () => {};
  fixture.api.send.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new TypeError("Failed to fetch"));
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "A" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像"), {
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });
  });
  act(() => fixture.clock.advance(1000));
  await act(async () => fail());
  cleanup();
  fixture.forgetStores();

  await open(fixture);

  expect(screen.getByRole("alert")).toAppearAfter(replyBox());
  expect(screen.getByText("画像は添え直してください")).toAppearAfter(replyBox());
  expect({
    text: replyBox().value,
    notice: screen.getByRole("alert").textContent,
    images: screen.queryByText("画像は添え直してください")?.textContent ?? null,
  }).toEqual({
    text: "A",
    notice: "未送信: Failed to fetch",
    images: "画像は添え直してください",
  });
});

it("送信の応答を待つあいだに書いた文は、送れた後も入力欄に残り、書きかけとして保存する", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  let deliver = () => {};
  fixture.api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        deliver = () => resolve({ result: "delivered", queueItem: null });
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "最初" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  fireEvent.change(replyBox(), { target: { value: "最初 続きを書いている" } });

  await act(async () => deliver());

  expect({
    text: replyBox().value,
    saved: fixture.api.saveDraft.mock.calls.map(([, body]) => body.text),
  }).toEqual({ text: "最初 続きを書いている", saved: ["最初 続きを書いている"] });
});

it("送信の応答を待つあいだに書いた文は、送信が失敗した後に開き直しても、「未送信」と一緒に入力欄に残る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  let fail = () => {};
  fixture.api.send.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new TypeError("Failed to fetch"));
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "最初" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  fireEvent.change(replyBox(), { target: { value: "最初 続きを書いている" } });
  await act(async () => fixture.clock.advance(600));
  await act(async () => fail());
  await act(async () => fixture.clock.advance(1000));
  cleanup();
  fixture.forgetStores();

  await open(fixture);

  expect({ text: replyBox().value, notice: screen.getByRole("alert").textContent }).toEqual({
    text: "最初 続きを書いている",
    notice: "未送信: Failed to fetch",
  });
});

it("送信に失敗した後に文を直して書きかけを保存しても、開き直すと「未送信」と直した文が残る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "送れなかった" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  await act(async () => fixture.clock.advance(1000));
  fireEvent.change(replyBox(), { target: { value: "送れなかった。" } });
  await act(async () => fixture.clock.advance(600));
  cleanup();
  fixture.forgetStores();

  await open(fixture);

  expect({ text: replyBox().value, notice: screen.getByRole("alert").textContent }).toEqual({
    text: "送れなかった。",
    notice: "未送信: Failed to fetch",
  });
});

it("送れなかった返事の入力欄を空にすると「未送信」と「画像は添え直してください」が消え、端末の保存も消えて、開き直しても出ない", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.services.unsent.save("c1", {
    text: "画像を見て",
    reason: "Failed to fetch",
    editedAt: 90_000,
    images: true,
    answers: null,
  });
  await open(fixture);
  const notices = () => ({
    unsent: screen.queryByRole("alert")?.textContent ?? null,
    images: screen.queryByText("画像は添え直してください")?.textContent ?? null,
  });
  const restored = notices();

  fireEvent.change(replyBox(), { target: { value: "" } });
  const cleared = notices();
  await act(async () => fixture.clock.advance(600));
  const stored = fixture.services.unsent.get("c1");
  cleanup();
  fixture.forgetStores();
  await open(fixture);

  expect({ restored, cleared, stored, reopened: { text: replyBox().value, ...notices() } }).toEqual(
    {
      restored: { unsent: "未送信: Failed to fetch", images: "画像は添え直してください" },
      cleared: { unsent: null, images: null },
      stored: null,
      reopened: { text: "", unsent: null, images: null },
    },
  );
});

it("画像を添えて送れなかった返事は、文を消して画像だけになっても「未送信」を出したままにする", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像"), {
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });
  });
  fireEvent.change(replyBox(), { target: { value: "これを見て" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  fireEvent.change(replyBox(), { target: { value: "" } });

  expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
    "送れませんでした: Failed to fetch",
    "未送信: Failed to fetch",
  ]);
});

it("画像を添えて送れなかった発言は、開き直しても送り直しに失敗しても、「未送信」と「画像は添え直してください」を出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.services.unsent.save("c1", {
    text: "画像を見て",
    reason: "Failed to fetch",
    editedAt: 90_000,
    images: true,
    answers: null,
  });
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  cleanup();
  fixture.forgetStores();
  await open(fixture);
  act(() => fixture.clock.advance(1000));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  cleanup();
  fixture.forgetStores();

  await open(fixture);

  expect({
    text: replyBox().value,
    notice: screen.getByRole("alert").textContent,
    images: screen.queryByText("画像は添え直してください")?.textContent ?? null,
  }).toEqual({
    text: "画像を見て",
    notice: "未送信: Failed to fetch",
    images: "画像は添え直してください",
  });
});

it("「画像は添え直してください」を出している会話で、つながらないあいだに文を直して書きかけの保存が失敗しても、開き直すと「画像は添え直してください」を出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.services.unsent.save("c1", {
    text: "画像を見て",
    reason: "Failed to fetch",
    editedAt: 90_000,
    images: true,
    answers: null,
  });
  fixture.setConnected(false);
  fixture.api.saveDraft.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "画像を見て直して" } });
  await act(async () => fixture.clock.advance(600));
  cleanup();
  fixture.forgetStores();

  await open(fixture);

  expect({
    text: replyBox().value,
    images: screen.getByText("画像は添え直してください").textContent,
    saved: fixture.api.saveDraft.mock.calls.map(([, body]) => body.text),
  }).toEqual({
    text: "画像を見て直して",
    images: "画像は添え直してください",
    saved: ["画像を見て直して"],
  });
});

it("（US-083）AI が作業中の会話を開くと、会話の本文の末尾の最後の行のすぐ下に作業中の表示が出て、画面の下の状況の行には出ない", async () => {
  const fixture = conversationFixture(snapshot({ runState: "working" }), [
    userMessage(1, "実装して"),
  ]);

  await open(fixture, true);

  const main = screen.getByRole("main");
  const working = within(main).getByLabelText("作業中の状況");
  const last = screen.getByText("実装して");
  expect({
    text: working.textContent,
    afterLast: Boolean(last.compareDocumentPosition(working) & Node.DOCUMENT_POSITION_FOLLOWING),
    status:
      screen
        .queryByRole("status", { name: "状況の行" })
        ?.querySelector('[aria-label="作業中の状況"]') ?? null,
  }).toEqual({ text: "· 考え中… (1分39秒)", afterLast: true, status: null });
});

it("（US-083）AI が質問を待つあいだは、会話の本文の末尾に作業中の表示の余白を残さない", async () => {
  const data = snapshot({ runState: "working" });
  const fixture = conversationFixture(data, [
    userMessage(1, "期限を決めて"),
    question(2, ["30 分", "1 時間"]),
  ]);
  await open(fixture, true);
  const main = screen.getByRole("main");
  const working = within(main).getByLabelText("作業中の状況").textContent;
  await act(async () => {
    data.conversation = { ...data.conversation, runState: "waiting_answer" };
    await fixture.stores.get("c1")!.refresh();
  });
  const frame = screen.getByRole("group", { name: "Q1" });
  expect({
    working,
    waiting: {
      trailing: Boolean(main.lastElementChild?.contains(frame)),
      label: within(main).queryByLabelText("作業中の状況") === null,
    },
  }).toEqual({
    working: "· 考え中… (1分39秒)",
    waiting: { trailing: true, label: true },
  });
});

async function openFreeInput(group = "Q1") {
  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("group", { name: group })).getByRole("button", {
        name: /選択肢にない \(自由に書く\)/,
      }),
    );
  });
}

it("文章で答える欄の保存がつながらずに失敗すると、端末に残して開き直しても欄に戻り、つながったらサーバーに保存して端末に残した回答を消す", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    question(2, ["30 分", "1 時間"]),
  ]);
  fixture.api.saveAnswers.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  await openFreeInput();
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
    target: { value: "45 分にしたい" },
  });
  await act(async () => fixture.clock.advance(500));
  cleanup();
  fixture.forgetStores();
  fixture.setConnected(false);

  await open(fixture);
  const restored = (
    screen.getByRole("textbox", { name: "Q1 に自由に答える" }) as HTMLTextAreaElement
  ).value;
  await act(async () => fixture.setConnected(true));

  expect({
    restored,
    saved: fixture.api.saveAnswers.mock.calls,
    stored: fixture.services.unsent.get("c1"),
  }).toEqual({
    restored: "45 分にしたい",
    saved: [
      ["c1", 2, { "0": { choices: [], text: "45 分にしたい" } }],
      ["c1", 2, { "0": { choices: [], text: "45 分にしたい" } }],
    ],
    stored: null,
  });
});

function mixedQuestion(seq: number) {
  const event = question(seq, []);
  if (event.type !== "question") throw new Error("質問が必要です");
  return {
    ...event,
    payload: {
      ...event.payload,
      questions: [
        { ...event.payload.questions[0], header: "秘密" },
        { ...event.payload.questions[0], header: "公開" },
      ],
      secret: [0],
    },
  };
}

it("スマホで回答の保存が失敗しても、端末には同じ質問の通常の回答だけを残す", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "質問して"),
    mixedQuestion(2),
  ]);
  fixture.api.saveAnswers.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 への回答" }), {
    target: { value: "架空の秘密" },
  });
  fireEvent.change(screen.getByRole("textbox", { name: "Q2 への回答" }), {
    target: { value: "通常の回答" },
  });
  await act(async () => fixture.clock.advance(500));

  expect(fixture.services.unsent.get("c1")?.answers?.answers).toEqual({
    "1": { choices: [], text: "通常の回答" },
  });
});

it("端末に残っていた秘密の回答を消し、通常の回答だけを復元して再送する", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "質問して"),
    mixedQuestion(2),
  ]);
  const ordinary = { "1": { choices: [], text: "通常の回答" } };
  fixture.services.unsent.keepAnswers("c1", {
    questionSeq: 2,
    answers: { ...ordinary, "0": { choices: [], text: "架空の秘密" } },
  });
  fixture.setConnected(false);
  await open(fixture);

  expect((screen.getByRole("textbox", { name: "Q1 への回答" }) as HTMLTextAreaElement).value).toBe(
    "",
  );
  expect(fixture.services.unsent.get("c1")?.answers?.answers).toEqual(ordinary);
  await act(async () => fixture.setConnected(true));
  expect(fixture.api.saveAnswers.mock.calls).toEqual([["c1", 2, ordinary]]);
});

it("秘密の回答の保存中に質問が変わってから失敗しても、前の回答を端末に書き込まない", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "質問して"),
    mixedQuestion(2),
  ]);
  let fail!: (reason: Error) => void;
  fixture.api.saveAnswers.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  await open(fixture);
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 への回答" }), {
    target: { value: "架空の秘密" },
  });
  await act(async () => fixture.clock.advance(500));
  await act(async () => fixture.stores.get("c1")!.receiveEvent(question(3, [])));
  await act(async () => fail(new TypeError("Failed to fetch")));

  expect(fixture.services.unsent.get("c1")).toBeNull();
});

it("回答の保存に失敗した後に次の質問が届くと、次の質問の欄に前の質問の答えを出さず、選んだ答えだけを次の質問の回答として保存する", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    question(2, ["30 分", "1 時間"]),
  ]);
  fixture.api.saveAnswers.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  await openFreeInput();
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
    target: { value: "45 分にしたい" },
  });
  await act(async () => fixture.clock.advance(500));
  await act(async () => fixture.stores.get("c1")!.receiveEvent(question(3, ["30 分", "1 時間"])));
  const next = screen.getAllByRole("group", { name: "Q1" }).at(-1)!;
  await act(async () => {
    fireEvent.click(within(next).getByRole("button", { name: /選択肢にない \(自由に書く\)/ }));
  });
  const text = (
    within(next).getByRole("textbox", { name: "Q1 に自由に答える" }) as HTMLTextAreaElement
  ).value;

  await act(async () => {
    fireEvent.click(within(next).getByRole("button", { name: "B. 1 時間" }));
  });

  expect({ text, saved: fixture.api.saveAnswers.mock.calls }).toEqual({
    text: "",
    saved: [
      ["c1", 2, { "0": { choices: [], text: "45 分にしたい" } }],
      ["c1", 3, { "0": { choices: ["1 時間"], text: null } }],
    ],
  });
});

it("回答の保存に失敗した質問がほかの端末で答えられると、つながっても失敗した回答を保存しにいかない", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    question(2, ["30 分", "1 時間"]),
  ]);
  fixture.api.saveAnswers.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
  });
  await act(async () =>
    fixture.stores.get("c1")!.receiveEvent({
      type: "answer",
      payload: {
        request_id: "q2",
        answers: { "0": { choices: ["1 時間"], text: null } },
        as_message: false,
      },
      seq: 3,
      createdAt: 3000,
    } as never),
  );

  act(() => fixture.setConnected(false));
  await act(async () => fixture.setConnected(true));

  expect({
    answered: screen.getByText("回答済み").textContent,
    saved: fixture.api.saveAnswers.mock.calls,
  }).toEqual({
    answered: "回答済み",
    saved: [["c1", 2, { "0": { choices: ["30 分"], text: null } }]],
  });
});

it("回答の保存の応答を待つあいだに書いた文は、その保存が失敗すると、書いた文も端末に残して開き直したときに戻す", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    question(2, ["30 分", "1 時間"]),
  ]);
  let fail = () => {};
  fixture.api.saveAnswers.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new TypeError("Failed to fetch"));
      }),
  );
  await open(fixture);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
  });
  await openFreeInput();
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
    target: { value: "移動の時間も入れて" },
  });
  await act(async () => fixture.clock.advance(500));
  await act(async () => fail());
  cleanup();
  fixture.forgetStores();
  fixture.setConnected(false);

  await open(fixture);

  expect({
    pressed: screen.getByRole("button", { name: "✓ A. 30 分" }).getAttribute("aria-pressed"),
    text: (screen.getByRole("textbox", { name: "Q1 に自由に答える" }) as HTMLTextAreaElement).value,
  }).toEqual({ pressed: "true", text: "移動の時間も入れて" });
});

it("文章で答える欄に書いてすぐ「回答をまとめて送る」を押すと、書いた文を含めて保存してから送り、後から保存を送らない", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    multiQuestion(2, ["30 分", "1 時間"]),
  ]);
  await open(fixture);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
  });
  await openFreeInput();
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
    target: { value: "移動の時間も入れて" },
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /回答をまとめて送る/ }));
  });
  await act(async () => fixture.clock.advance(600));

  expect({
    saved: fixture.api.saveAnswers.mock.calls,
    sent: fixture.api.sendAnswers.mock.calls,
  }).toEqual({
    saved: [
      ["c1", 2, { "0": { choices: ["30 分"], text: null } }],
      ["c1", 2, { "0": { choices: ["30 分"], text: "移動の時間も入れて" } }],
    ],
    sent: [["c1", { questionSeq: 2, confirmUnanswered: false }]],
  });
});

function holdSaveAnswers(fixture: ReturnType<typeof conversationFixture>) {
  const original = fixture.api.saveAnswers.getMockImplementation()!;
  const held: (() => void)[] = [];
  fixture.api.saveAnswers.mockImplementationOnce(
    (...args) =>
      new Promise((resolve) => {
        held.push(() => void original(...args).then(resolve));
      }),
  );
  return () => held.splice(0).forEach((release) => release());
}

it("選択肢を押すと、回答の保存の応答を待たずに選んだ印と答えた件数を出す", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    multiQuestion(2, ["30 分", "1 時間"]),
  ]);
  await open(fixture);
  const release = holdSaveAnswers(fixture);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
  });
  const shown = {
    pressed: screen.getByRole("button", { name: "✓ A. 30 分" }).getAttribute("aria-pressed"),
    send: screen.getByRole("button", { name: /回答をまとめて送る/ }).textContent,
  };
  await act(async () => release());

  expect(shown).toEqual({ pressed: "true", send: "回答をまとめて送る (1 / 1 件)" });
});

it("文の保存の応答を待つあいだに別の問いの選択肢を押すと、応答の後に文と選択肢の両方を保存し、送るときも両方を答えにする", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "決めて"),
    {
      type: "question",
      payload: {
        request_id: "q2",
        questions: [
          {
            question: "理由は?",
            header: "理由",
            multi_select: false,
            options: [{ label: "A", description: "" }],
          },
          {
            question: "期限は?",
            header: "期限",
            multi_select: false,
            options: [{ label: "今日", description: "" }],
          },
        ],
      },
      seq: 2,
      createdAt: 2000,
    } as never,
  ]);
  await open(fixture);
  const release = holdSaveAnswers(fixture);
  await openFreeInput();
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
    target: { value: "移動の時間も入れて" },
  });
  await act(async () => fixture.clock.advance(500));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "A. 今日" }));
  });
  await act(async () => release());

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /回答をまとめて送る/ }));
  });

  expect({
    saved: fixture.api.saveAnswers.mock.calls.map(([, , answers]) => answers),
    sent: fixture.api.sendAnswers.mock.calls,
  }).toEqual({
    saved: [
      { "0": { choices: [], text: "移動の時間も入れて" } },
      {
        "0": { choices: [], text: "移動の時間も入れて" },
        "1": { choices: ["今日"], text: null },
      },
    ],
    sent: [["c1", { questionSeq: 2, confirmUnanswered: false }]],
  });
});

it("選択肢の保存の応答を待つあいだに文を書いてすぐ「回答をまとめて送る」を押すと、応答を待ってから選択肢と文の両方を保存して送る", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    multiQuestion(2, ["30 分", "1 時間"]),
  ]);
  await open(fixture);
  const release = holdSaveAnswers(fixture);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
  });
  await openFreeInput();
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
    target: { value: "移動の時間も入れて" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /回答をまとめて送る/ }));
  });
  const sentBeforeResponse = [...fixture.api.sendAnswers.mock.calls];

  await act(async () => release());

  expect({
    sentBeforeResponse,
    saved: fixture.api.saveAnswers.mock.calls.map(([, , answers]) => answers),
    sent: fixture.api.sendAnswers.mock.calls,
  }).toEqual({
    sentBeforeResponse: [],
    saved: [
      { "0": { choices: ["30 分"], text: null } },
      { "0": { choices: ["30 分"], text: "移動の時間も入れて" } },
    ],
    sent: [["c1", { questionSeq: 2, confirmUnanswered: false }]],
  });
});

it("「回答をまとめて送る」の前の文の保存が失敗すると、回答を送らずに失敗の理由を出し、後から保存を送り直さない", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    multiQuestion(2, ["30 分", "1 時間"]),
  ]);
  fixture.api.saveAnswers.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await open(fixture);
  await openFreeInput();
  fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
    target: { value: "45 分にしたい" },
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /回答をまとめて送る/ }));
  });
  const message = screen.getByRole("alert").textContent;
  await act(async () => fixture.clock.advance(600));

  expect({
    sent: fixture.api.sendAnswers.mock.calls,
    saved: fixture.api.saveAnswers.mock.calls.length,
    message,
  }).toEqual({ sent: [], saved: 1, message: "Failed to fetch" });
});

it("端末に残した未送信より後にほかの端末で書きかけが保存されていると、開いたときに後から書いた書きかけを出し、端末の保存を消す", async () => {
  const data = snapshot();
  data.draft = { text: "PC で後から書いた", images: [], updatedAt: 90_000, updatedBy: "pc-tab" };
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  fixture.services.unsent.save("c1", {
    text: "スマホで送れなかった",
    reason: "Failed to fetch",
    editedAt: 80_000,
    images: false,
    answers: null,
  });

  await open(fixture);

  expect({
    text: (screen.getByRole("textbox", { name: "返事" }) as HTMLTextAreaElement).value,
    stored: fixture.services.unsent.get("c1"),
  }).toEqual({ text: "PC で後から書いた", stored: null });
});

it.each([
  { runState: "failed", stopReason: "error", button: "再開する" },
  { runState: "usage_limited", stopReason: "usage_limit", button: "いま再開する" },
  { runState: "stopped", stopReason: "restarted", button: "再開する" },
] as const)(
  "$runState ($stopReason) の会話の「$button」を押すと、再開を送る",
  async ({ runState, stopReason, button }) => {
    const fixture = conversationFixture(snapshot({ runState, stopReason }), [
      userMessage(1, "実装して"),
    ]);
    await open(fixture);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: button }));
    });

    expect(fixture.api.resume.mock.calls).toEqual([["c1"]]);
  },
);

it("許可の確認で「拒否する」を押すと、拒否を AI に返す", async () => {
  const data = snapshot({ runState: "waiting_permission" });
  data.pendingPermission = { requestId: "r1", seq: 2, toolName: "Bash", summary: "rm -rf dist" };
  const fixture = conversationFixture(data, [userMessage(1, "片付けて")]);
  await open(fixture);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "拒否する" }));
  });

  expect(fixture.api.permission.mock.calls).toEqual([["c1", "r1", "deny"]]);
});

it("画面が隠れているあいだに許可の答えの送信が失敗すると、画面がまた見えたときに失敗の文を出し、そこから 3 秒で消す", async () => {
  const data = snapshot({ runState: "waiting_permission" });
  data.pendingPermission = { requestId: "r1", seq: 2, toolName: "Bash", summary: "rm -rf dist" };
  const fixture = conversationFixture(data, [userMessage(1, "片付けて")]);
  let fail = () => {};
  fixture.api.permission.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new TypeError("Failed to fetch"));
      }),
  );
  await open(fixture);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "拒否する" }));
  });
  act(() => fixture.setVisible(false));
  await act(async () => fail());
  act(() => fixture.clock.advance(3500));

  act(() => fixture.setVisible(true));
  const shown = screen.getByRole("alert").textContent;
  act(() => fixture.clock.advance(2999));
  const before = screen.getByRole("alert").textContent;
  act(() => fixture.clock.advance(1));

  expect({ shown, before, after: screen.queryByRole("alert") }).toEqual({
    shown: "Failed to fetch",
    before: "Failed to fetch",
    after: null,
  });
});

describe("1 問だけで複数選べない質問では確定で送る", () => {
  const answerQuestion = (source?: "ask_developer", options = true): Event =>
    ({
      type: "question",
      payload: {
        request_id: "q2",
        ...(source ? { source } : {}),
        questions: [
          {
            question: "期限はどうしますか?",
            header: "期限",
            multi_select: false,
            options: options
              ? [
                  { label: "30 分", description: "" },
                  { label: "1 時間", description: "" },
                ]
              : [],
          },
        ],
      },
      seq: 2,
      createdAt: 2000,
    }) as Event;
  const png = (name = "a.png") => new File(["image"], name, { type: "image/png" });
  const imageInput = () => screen.getByLabelText("Q1 の回答の画像") as HTMLInputElement;
  const openQuestion = async (
    question = answerQuestion(),
    data = snapshot({ runState: "waiting_answer" }),
  ) => {
    const fixture = conversationFixture(data, [userMessage(1, "期限を決めて"), question]);
    await open(fixture);
    return fixture;
  };

  it("選択肢を押すと保存して、保存した回答を写しに付けてそのまま送る", async () => {
    const fixture = await openQuestion();
    const release = holdSaveAnswers(fixture);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
    });
    const shown = {
      pressed: screen.getByRole("button", { name: "✓ A. 30 分" }).getAttribute("aria-pressed"),
      disabled: (screen.getByRole("button", { name: "✓ A. 30 分" }) as HTMLButtonElement).disabled,
      sends: fixture.api.sendAnswers.mock.calls.length,
    };
    await act(async () => release());
    expect(shown).toEqual({ pressed: "true", disabled: true, sends: 0 });
    await vi.waitFor(() =>
      expect(fixture.api.sendAnswers).toHaveBeenCalledWith("c1", {
        questionSeq: 2,
        confirmUnanswered: true,
        confirmedAnswers: { "0": { choices: ["30 分"], text: null } },
      }),
    );
  });

  it("送る前の回答に文と画像が保存済みのとき選択肢を押すと、文と画像を残して保存して送る", async () => {
    const data = snapshot({ runState: "waiting_answer" });
    data.pendingAnswers = {
      questionSeq: 2,
      answers: { "0": { choices: [], text: "45 分にしたい", images: ["img-a"] } },
    };
    const fixture = await openQuestion(answerQuestion("ask_developer"), data);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
    });
    await waitFor(() =>
      expect(fixture.api.sendAnswers).toHaveBeenCalledWith("c1", {
        questionSeq: 2,
        confirmUnanswered: true,
        confirmedAnswers: {
          "0": { choices: ["30 分"], text: "45 分にしたい", images: ["img-a"] },
        },
      }),
    );
    expect(fixture.api.saveAnswers.mock.lastCall).toEqual([
      "c1",
      2,
      { "0": { choices: ["30 分"], text: "45 分にしたい", images: ["img-a"] } },
    ]);
  });

  it("秘密の質問でも選択肢を押すと保存してそのまま送る", async () => {
    const question = answerQuestion();
    if (question.type !== "question") throw new Error("質問が必要です");
    const fixture = await openQuestion({
      ...question,
      payload: { ...question.payload, secret: [0] },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
    });
    await vi.waitFor(() =>
      expect(fixture.api.sendAnswers).toHaveBeenCalledWith("c1", {
        questionSeq: 2,
        confirmUnanswered: true,
        confirmedAnswers: { "0": { choices: ["30 分"], text: null } },
      }),
    );
  });

  it("選択肢の送信の応答を待つあいだは選択肢の行を押せず、2 回押しても 1 回だけ送る", async () => {
    const fixture = await openQuestion();
    let release = () => {};
    fixture.api.sendAnswers.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
    });
    await vi.waitFor(() => expect(fixture.api.sendAnswers).toHaveBeenCalledTimes(1));
    const button = screen.getByRole("button", { name: "✓ A. 30 分" }) as HTMLButtonElement;
    expect({
      disabled: button.disabled,
      other: (screen.getByRole("button", { name: "B. 1 時間" }) as HTMLButtonElement).disabled,
    }).toEqual({ disabled: true, other: true });
    fireEvent.click(button);
    await act(async () => release());
    expect(fixture.api.sendAnswers).toHaveBeenCalledTimes(1);
  });

  it("確定の送信の応答を待つあいだは確定を押せず、2 回押しても 1 回だけ送る", async () => {
    const fixture = await openQuestion(answerQuestion(undefined, false));
    let release = () => {};
    fixture.api.sendAnswers.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve({});
        }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Q1 への回答" }), {
      target: { value: "在庫から引く" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "確定" }));
    });
    await vi.waitFor(() => expect(fixture.api.sendAnswers).toHaveBeenCalledTimes(1));
    const confirm = screen.getByRole("button", { name: "確定" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.click(confirm);
    await act(async () => release());
    expect(fixture.api.sendAnswers).toHaveBeenCalledTimes(1);
  });

  it("確定を押すと、文と画像を保存してそのまま送る", async () => {
    const fixture = await openQuestion(answerQuestion("ask_developer"));
    fixture.api.upload.mockImplementationOnce(async () => ({ image: { id: "img-a" } }));
    await openFreeInput();
    await act(async () => {
      fireEvent.change(imageInput(), { target: { files: [png()] } });
    });
    await vi.waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "添えた画像 1" })
          .querySelector("img")
          ?.getAttribute("src"),
      ).toBe("/api/conversations/c1/images/img-a"),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Q1 に自由に答える" }), {
      target: { value: "45 分にしたい" },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "確定" }));
    });
    await vi.waitFor(() =>
      expect(fixture.api.sendAnswers).toHaveBeenCalledWith("c1", {
        questionSeq: 2,
        confirmUnanswered: true,
        confirmedAnswers: {
          "0": { choices: [], text: "45 分にしたい", images: ["img-a"] },
        },
      }),
    );
    expect(fixture.api.saveAnswers).toHaveBeenLastCalledWith("c1", 2, {
      "0": { choices: [], text: "45 分にしたい", images: ["img-a"] },
    });
  });

  it("文も画像も空のまま確定すると、保存も送信もせず PC の決めると同じ文を出す", async () => {
    const cases = [
      { source: undefined, message: "内容が空です。書いてから送ってください" },
      { source: "ask_developer" as const, message: "回答を書くか、画像を貼ってください" },
    ];
    for (const { source, message } of cases) {
      const fixture = await openQuestion(answerQuestion(source, false));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "確定" }));
      });
      expect({
        alert: screen.getByRole("alert").textContent,
        saves: fixture.api.saveAnswers.mock.calls,
        sends: fixture.api.sendAnswers.mock.calls,
      }).toEqual({ alert: message, saves: [], sends: [] });
      cleanup();
    }
  });

  it("送れなかったときは回答と質問を残し、同じ選択肢を選び直すと印を外さずに送り直し、別の選択肢は置き換えて送る", async () => {
    const fixture = await openQuestion();
    fixture.api.sendAnswers.mockRejectedValueOnce(
      new ConversationApiError(500, "internal", "送れませんでした"),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
    });
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("送れませんでした"));
    expect({
      selected: screen.getByRole("button", { name: "✓ A. 30 分" }).getAttribute("aria-pressed"),
      question: screen.getByText(/期限はどうしますか/).textContent,
    }).toEqual({ selected: "true", question: "•Q1. 期限はどうしますか?" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "✓ A. 30 分" }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "B. 1 時間" }));
    });
    expect(fixture.api.sendAnswers.mock.calls.map(([, body]) => body.confirmedAnswers)).toEqual([
      { "0": { choices: ["30 分"], text: null } },
      { "0": { choices: ["30 分"], text: null } },
      { "0": { choices: ["1 時間"], text: null } },
    ]);
  });

  it("確定が送れなかったときは回答と質問を残し、確定し直すと送り直す", async () => {
    const fixture = await openQuestion(answerQuestion(undefined, false));
    fixture.api.sendAnswers.mockRejectedValueOnce(
      new ConversationApiError(500, "internal", "送れませんでした"),
    );
    const input = screen.getByRole("textbox", { name: "Q1 への回答" });
    fireEvent.change(input, { target: { value: "在庫から引く" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "確定" }));
    });
    await vi.waitFor(() => expect(screen.getByRole("alert").textContent).toBe("送れませんでした"));
    expect({
      input: (input as HTMLTextAreaElement).value,
      question: screen.getByText(/期限はどうしますか/).textContent,
    }).toEqual({ input: "在庫から引く", question: "•Q1. 期限はどうしますか?" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "確定" }));
    });
    expect(fixture.api.sendAnswers.mock.calls.map(([, body]) => body.confirmedAnswers)).toEqual([
      { "0": { choices: [], text: "在庫から引く" } },
      { "0": { choices: [], text: "在庫から引く" } },
    ]);
  });

  it("ほかの端末が同じあいだに回答を変えていたら、送らずに読み直して answers_changed を知らせる", async () => {
    const fixture = await openQuestion();
    const originalGet = fixture.api.get.getMockImplementation()!;
    const originalSave = fixture.api.saveAnswers.getMockImplementation()!;
    let changed = false;
    fixture.api.get.mockImplementation(async (id) => {
      const result = await originalGet(id);
      return changed
        ? {
            ...result,
            pendingAnswers: {
              questionSeq: 2,
              answers: { "0": { choices: ["1 時間"], text: null } },
            },
          }
        : result;
    });
    fixture.api.saveAnswers.mockImplementation(async (id, seq, answers) => {
      const result = await originalSave(id, seq, answers);
      changed = true;
      return result;
    });
    fixture.api.sendAnswers.mockRejectedValueOnce(
      new ConversationApiError(
        409,
        "answers_changed",
        "回答が変わりました。内容を確認してからもう一度送ってください。",
      ),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
    });
    await vi.waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "回答が変わりました。内容を確認してからもう一度送ってください。",
      ),
    );
    expect({
      sends: fixture.api.sendAnswers.mock.calls.length,
      selected: screen.getByRole("button", { name: "✓ B. 1 時間" }).getAttribute("aria-pressed"),
    }).toEqual({ sends: 1, selected: "true" });
  });

  it("画像を上げているあいだに選択肢を押すと、上げ終わってから画像を含めて 1 回だけ保存して送る", async () => {
    const fixture = await openQuestion(answerQuestion("ask_developer"));
    let uploaded = () => {};
    fixture.api.upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          uploaded = () => resolve({ image: { id: "img-a" } });
        }),
    );
    await openFreeInput();
    await act(async () => {
      fireEvent.change(imageInput(), { target: { files: [png()] } });
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "A. 30 分" }));
    });
    expect({
      saves: fixture.api.saveAnswers.mock.calls,
      sends: fixture.api.sendAnswers.mock.calls,
    }).toEqual({ saves: [], sends: [] });
    await act(async () => uploaded());
    await vi.waitFor(() =>
      expect(fixture.api.sendAnswers).toHaveBeenCalledWith("c1", {
        questionSeq: 2,
        confirmUnanswered: true,
        confirmedAnswers: {
          "0": { choices: ["30 分"], text: null, images: ["img-a"] },
        },
      }),
    );
    expect(fixture.api.saveAnswers.mock.calls).toEqual([
      ["c1", 2, { "0": { choices: ["30 分"], text: null, images: ["img-a"] } }],
    ]);
  });
});

it("複数選べる問いで 2 つ選び、ほかの問いに答えずに送ると、2 つを答えにして、答えていない問いがあることを認めて送る", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "決めて"),
    {
      type: "question",
      payload: {
        request_id: "q2",
        questions: [
          {
            question: "対象は?",
            header: "対象",
            multi_select: true,
            options: [
              { label: "API", description: "" },
              { label: "画面", description: "" },
            ],
          },
          {
            question: "期限は?",
            header: "期限",
            multi_select: false,
            options: [{ label: "今日", description: "" }],
          },
        ],
      },
      seq: 2,
      createdAt: 2000,
    } as never,
  ]);
  await open(fixture);

  for (const label of ["A. API", "B. 画面"])
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: label }));
    });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /回答をまとめて送る/ }));
  });

  expect(fixture.api.sendAnswers.mock.calls).toEqual([
    [
      "c1",
      {
        questionSeq: 2,
        confirmUnanswered: true,
        confirmedAnswers: { "0": { choices: ["API", "画面"], text: null } },
      },
    ],
  ]);
});

const queued = (id: string, text: string, position: number): Snapshot["queue"][number] => ({
  id,
  text,
  images: [],
  position,
  stockItemId: null,
  clientId: null,
  createdAt: 0,
});

const queueRow = (text: string) => within(screen.getByText(text).parentElement!);

it("AI が作業中に書いて「送る」を押すと、AI を止めずに預ける送り方で送る", async () => {
  const fixture = conversationFixture(snapshot({ runState: "working" }), [
    userMessage(1, "実装して"),
  ]);
  await open(fixture, true);
  fireEvent.change(replyBox(), { target: { value: "BOM 付きのときも確かめて" } });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  expect(fixture.api.send.mock.calls.map(([, body]) => [body.text, body.mode])).toEqual([
    ["BOM 付きのときも確かめて", "send"],
  ]);
});

it("（US-029）AI が作業中に届いていない指示の行の「今すぐ送る」を押すと、本文の無い割り込みで届け、入力欄の書きかけは送らずに残す", async () => {
  const data = snapshot({ runState: "working" });
  data.queue = [queued("q1", "BOM 付きのときも確かめて", 1)];
  data.draft = { text: "書きかけ", images: [], updatedAt: 50_000, updatedBy: "pc-tab" };
  const fixture = conversationFixture(data, [userMessage(1, "文字化けを直して")]);
  fixture.api.send.mockImplementationOnce(async () => {
    data.queue = [];
    return { result: "delivered", queueItem: null };
  });
  await open(fixture, true);

  await act(async () => {
    fireEvent.click(
      queueRow("BOM 付きのときも確かめて").getByRole("button", { name: "今すぐ送る" }),
    );
  });

  expect({
    sent: fixture.api.send.mock.calls,
    reply: replyBox().value,
    row: screen.queryByText("BOM 付きのときも確かめて"),
  }).toEqual({
    sent: [["c1", { text: "", images: [], mode: "interrupt", clientMessageId: "id-2" }]],
    reply: "書きかけ",
    row: null,
  });
});

it("（US-029）AI を止めた後に届いていない指示が 2 件残っていると、どちらの行にも「2 件を今すぐ送る」を出し、後の行から押しても本文の無い割り込みを 1 回だけ送る", async () => {
  const data = snapshot({ runState: "stopped", stopReason: "user" });
  data.queue = [queued("q1", "BOM 付きのときも確かめて", 1), queued("q2", "テストも足して", 2)];
  const fixture = conversationFixture(data, [userMessage(1, "文字化けを直して")]);
  await open(fixture);
  const labels = ["BOM 付きのときも確かめて", "テストも足して"].map(
    (text) => queueRow(text).getAllByRole("button")[0].textContent,
  );

  await act(async () => {
    fireEvent.click(queueRow("テストも足して").getByRole("button", { name: "2 件を今すぐ送る" }));
  });

  expect({
    labels,
    sent: fixture.api.send.mock.calls.map(([, body]) => [body.text, body.images, body.mode]),
  }).toEqual({
    labels: ["2 件を今すぐ送る", "2 件を今すぐ送る"],
    sent: [["", [], "interrupt"]],
  });
});

it("「今すぐ送る」を押してから応答が届くまで、すべての行の「今すぐ送る」「取り消す」と入力欄の「送る」を押せない", async () => {
  const data = snapshot({ runState: "working" });
  data.queue = [queued("q1", "BOM 付きのときも確かめて", 1), queued("q2", "テストも足して", 2)];
  const fixture = conversationFixture(data, [userMessage(1, "文字化けを直して")]);
  let respond = () => {};
  fixture.api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        respond = () => resolve({ result: "delivered", queueItem: null });
      }),
  );
  await open(fixture, true);
  fireEvent.change(replyBox(), { target: { value: "書きかけ" } });
  const disabled = () => ({
    rows: ["BOM 付きのときも確かめて", "テストも足して"].map((text) =>
      queueRow(text)
        .getAllByRole("button")
        .map((button) => [button.textContent, (button as HTMLButtonElement).disabled]),
    ),
    send: (screen.getByRole("button", { name: "送る" }) as HTMLButtonElement).disabled,
  });

  await act(async () => {
    fireEvent.click(
      queueRow("BOM 付きのときも確かめて").getByRole("button", { name: "2 件を今すぐ送る" }),
    );
  });
  const pending = disabled();
  await act(async () => respond());

  expect({ pending, responded: disabled() }).toEqual({
    pending: {
      rows: [
        [
          ["2 件を今すぐ送る", true],
          ["取り消す", true],
        ],
        [
          ["2 件を今すぐ送る", true],
          ["取り消す", true],
        ],
      ],
      send: true,
    },
    responded: {
      rows: [
        [
          ["2 件を今すぐ送る", false],
          ["取り消す", false],
        ],
        [
          ["2 件を今すぐ送る", false],
          ["取り消す", false],
        ],
      ],
      send: false,
    },
  });
});

it("「今すぐ送る」が失敗すると、行を残して「送れませんでした: <サーバーの文>」を出し、入力欄の書きかけを未送信にせず、行の「今すぐ送る」「取り消す」と入力欄の「送る」を押せる状態に戻す", async () => {
  const data = snapshot({ runState: "working" });
  data.queue = [queued("q1", "BOM 付きのときも確かめて", 1)];
  data.draft = { text: "書きかけ", images: [], updatedAt: 50_000, updatedBy: "pc-tab" };
  const fixture = conversationFixture(data, [userMessage(1, "文字化けを直して")]);
  fixture.api.send.mockRejectedValueOnce(
    new ConversationApiError(400, "invalid_input", "入力を確認してください。"),
  );
  await open(fixture, true);

  await act(async () => {
    fireEvent.click(
      queueRow("BOM 付きのときも確かめて").getByRole("button", { name: "今すぐ送る" }),
    );
  });

  expect({
    row: queueRow("BOM 付きのときも確かめて").getAllByRole("button").length,
    alerts: screen.getAllByRole("alert").map((alert) => alert.textContent),
    reply: replyBox().value,
    unsent: fixture.services.unsent.get("c1"),
    disabled: [
      ...queueRow("BOM 付きのときも確かめて").getAllByRole("button"),
      screen.getByRole("button", { name: "送る" }),
    ].map((button) => [button.textContent, (button as HTMLButtonElement).disabled]),
  }).toEqual({
    row: 2,
    alerts: ["送れませんでした: 入力を確認してください。"],
    reply: "書きかけ",
    unsent: null,
    disabled: [
      ["今すぐ送る", false],
      ["取り消す", false],
      ["送る", false],
    ],
  });
});

it("停止の取り消しの帯が出ているときに「今すぐ送る」を押すと、帯を消す", async () => {
  const data = snapshot({ runState: "working" });
  data.queue = [queued("q1", "BOM 付きのときも確かめて", 1)];
  const fixture = conversationFixture(data, [userMessage(1, "文字化けを直して")]);
  await open(fixture, true);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "止める" }));
  });
  const shown = screen.getByRole("status", { name: "取り消しの帯" }).firstChild?.textContent;

  await act(async () => {
    fireEvent.click(
      queueRow("BOM 付きのときも確かめて").getByRole("button", { name: "今すぐ送る" }),
    );
  });

  expect({ shown, after: screen.queryByRole("status", { name: "取り消しの帯" }) }).toEqual({
    shown: "AI を止めました。作業は保存され、指示待ちになります",
    after: null,
  });
});

it.each([
  { outcome: "応答が届くと押せる", fails: false },
  { outcome: "再開に失敗しても押せる", fails: true },
])(
  "停止の帯の「取り消す」で送った再開の応答を待つあいだは「今すぐ送る」を押せず、$outcome",
  async ({ fails }) => {
    const data = snapshot({ runState: "working" });
    data.queue = [queued("q1", "BOM 付きのときも確かめて", 1)];
    const fixture = conversationFixture(data, [userMessage(1, "文字化けを直して")]);
    let respond = () => {};
    fixture.api.resume.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          respond = () => (fails ? reject(new TypeError("Failed to fetch")) : resolve({}));
        }),
    );
    await open(fixture, true);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "止める" }));
    });
    const now = () =>
      queueRow("BOM 付きのときも確かめて").getByRole("button", {
        name: "今すぐ送る",
      }) as HTMLButtonElement;

    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("status", { name: "取り消しの帯" })).getByRole("button", {
          name: "取り消す",
        }),
      );
    });
    const resuming = now().disabled;
    await act(async () => respond());

    expect({ resuming, resumed: now().disabled }).toEqual({ resuming: true, resumed: false });
  },
);

it("送った返事の取り消しの応答を待つあいだは「今すぐ送る」を押せず、応答が届くと押せる", async () => {
  const data = snapshot();
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  fixture.api.send.mockImplementationOnce(async () => {
    data.draft = null;
    data.queue = [queued("q1", "ほかの端末の指示", 1)];
    return { result: "delivered", queueItem: null };
  });
  let respond = () => {};
  fixture.api.retract.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        respond = () => resolve({ draft: null });
      }),
  );
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "直して" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
    receiveDeliveredReply(fixture);
  });
  const now = () =>
    queueRow("ほかの端末の指示").getByRole("button", { name: "今すぐ送る" }) as HTMLButtonElement;

  await act(async () => {
    fireEvent.click(
      within(screen.getByRole("status", { name: "取り消しの帯" })).getByRole("button", {
        name: "取り消す",
      }),
    );
  });
  const retracting = now().disabled;
  await act(async () => respond());

  expect({ retracting, retracted: now().disabled }).toEqual({
    retracting: true,
    retracted: false,
  });
});

function textNodeOf(text: string): Text {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    if (node.textContent === text) return node as Text;
  throw new Error(`文字列「${text}」がありません`);
}

function selectBetween(start: [text: string, offset: number], end: [text: string, offset: number]) {
  const range = document.createRange();
  range.setStart(textNodeOf(start[0]), start[1]);
  range.setEnd(textNodeOf(end[0]), end[1]);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function selectText(text: string, from: number, to: number) {
  selectBetween([text, from], [text, to]);
}

it("（US-081）AI の回答の文字を選んで質問を書いてストックし、ストックのシートから送る", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "期限は **30 分** です"),
  ]);
  await open(fixture);

  selectText("30 分", 0, 4);
  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "延ばせますか?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  fireEvent.click(screen.getByRole("button", { name: "ストック (1 件)" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "全部送る" }));
  });

  expect(fixture.stockApi.add.mock.calls).toEqual([
    [
      "c1",
      {
        kind: "question",
        text: "延ばせますか?",
        quote: {
          kind: "conversation",
          mode: "char",
          text: "30 分",
          start: { seq: 2, line: 0, col: 6 },
          end: { seq: 2, line: 0, col: 10 },
        },
      },
    ],
  ]);
  expect(fixture.stockApi.send.mock.calls).toEqual([
    ["c1", { kinds: "all", clientRequestId: expect.any(String) }],
  ]);
});

it("（US-096）スマホのストックのシートで「+」から画像を選ぶと縮小が並び、外した画像は件に付かず、付けた画像が件に付く", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "期限は **30 分** です"),
  ]);
  let uploaded = 0;
  fixture.api.upload.mockImplementation(async () => ({ image: { id: `img-${++uploaded}` } }));
  await open(fixture);
  selectText("30 分", 0, 4);
  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "この画面を見て" },
  });
  const attach = () => screen.getByLabelText("画像を足す");
  await act(async () => {
    fireEvent.change(attach(), {
      target: { files: [new File(["a"], "a.png", { type: "image/png" })] },
    });
  });
  const strip = screen.getByRole("list", { name: "添えた画像" });
  fireEvent.click(within(strip).getByRole("button", { name: "画像 1 を外す" }));
  await act(async () => {
    fireEvent.change(attach(), {
      target: { files: [new File(["b"], "b.png", { type: "image/png" })] },
    });
  });
  const stripAfter = screen.getByRole("list", { name: "添えた画像" });
  expect(stripAfter.querySelectorAll("img").length).toBe(1);
  expect([...stripAfter.querySelectorAll("img")].map((image) => image.getAttribute("src"))).toEqual(
    ["/api/conversations/c1/images/img-2"],
  );
  expect(
    within(stripAfter)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["添えた画像 1", "画像 1 を外す"]);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });
  expect(fixture.api.upload.mock.calls.map(([, file]) => file.name)).toEqual(["a.png", "b.png"]);
  expect(fixture.stockApi.add.mock.calls).toEqual([
    [
      "c1",
      {
        kind: "question",
        text: "この画面を見て",
        quote: {
          kind: "conversation",
          mode: "char",
          text: "30 分",
          start: { seq: 2, line: 0, col: 6 },
          end: { seq: 2, line: 0, col: 10 },
        },
        images: ["img-2"],
      },
    ],
  ]);
});

it("（US-096）スマホのストックのシートを画像と文を添えて閉じ、同じ範囲を選んで「質問」を押すと、残した文と画像が並ぶ", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "期限は **30 分** です"),
  ]);
  fixture.api.upload.mockImplementation(async () => ({ image: { id: "img-1" } }));
  await open(fixture);
  selectText("30 分", 0, 4);
  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "この画面を見て" },
  });
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像を足す"), {
      target: { files: [new File(["a"], "a.png", { type: "image/png" })] },
    });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  });
  document.getSelection()!.removeAllRanges();
  selectText("30 分", 0, 4);
  act(() => {
    document.dispatchEvent(new Event("selectionchange"));
  });
  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  const box = screen.getByRole("textbox", { name: "質問" }) as HTMLTextAreaElement;
  const strip = screen.getByRole("list", { name: "添えた画像" });
  const shown = {
    text: box.value,
    images: [...strip.querySelectorAll("img")].map((image) => image.getAttribute("src")),
  };
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });
  expect({ shown, added: fixture.stockApi.add.mock.calls }).toEqual({
    shown: { text: "この画面を見て", images: ["/api/conversations/c1/images/img-1"] },
    added: [
      [
        "c1",
        {
          kind: "question",
          text: "この画面を見て",
          quote: {
            kind: "conversation",
            mode: "char",
            text: "30 分",
            start: { seq: 2, line: 0, col: 6 },
            end: { seq: 2, line: 0, col: 10 },
          },
          images: ["img-1"],
        },
      ],
    ],
  });
});

it("（US-081）AI の発言の表で、1 行目の 2 列目から 2 行目の 1 列目までを選んで質問をストックすると、見えていない 3 列目と縦棒も含めて、PC と同じ行と桁の引用にする", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "状態を教えて"),
    assistantText(
      2,
      [
        "状態は次のとおりです。",
        "",
        "| 名前 | 状態 | 備考 |",
        "| --- | --- | --- |",
        "| **在庫** | 引き当て済み | 30 分で戻す |",
        "| 予約 | 待ち | なし |",
      ].join("\n"),
    ),
  ]);
  await open(fixture);
  selectBetween(["引き当て済み", 2], ["予約", 1]);

  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "戻すのは誰?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });

  expect(fixture.stockApi.add.mock.calls).toEqual([
    [
      "c1",
      {
        kind: "question",
        text: "戻すのは誰?",
        quote: {
          kind: "conversation",
          mode: "char",
          text: "当て済み | 30 分で戻す |\n| 予",
          start: { seq: 2, line: 4, col: 13 },
          end: { seq: 2, line: 5, col: 3 },
        },
      },
    ],
  ]);
});

it("AI の発言の文字を選んだあとに開発者の発言を選び直すと、選んだ範囲の帯と「質問」「指示」を消す", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "期限は **30 分** です"),
  ]);
  await open(fixture);
  selectText("30 分", 0, 4);
  expect((await screen.findByText(/^選んだ範囲/)).textContent).toBe("選んだ範囲: 30 分");

  selectText("期限を決めて", 0, 6);

  await waitFor(() =>
    expect({
      selected: document.getSelection()!.toString(),
      band: screen.queryByText(/^選んだ範囲/)?.textContent ?? null,
    }).toEqual({ selected: "期限を決めて", band: null }),
  );
});

it("ストックのシートで「質問だけ」を押すと、質問のストックだけを送る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await fixture.stockApi.add("c1", {
    kind: "question",
    text: "延ばせますか?",
    quote: { kind: "terminal", mode: "line", text: "" },
  });
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  fireEvent.click(await screen.findByRole("button", { name: "ストック (1 件)" }));

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "質問だけ" }));
  });

  expect(fixture.stockApi.send.mock.calls).toEqual([
    ["c1", { kinds: "questions", clientRequestId: expect.any(String) }],
  ]);
});

it("（US-020）スマホのストックのシートで 1 件を押すと引用元と本文の全文 (本文は Markdown で描画) が開き、もう一度押すと畳まれる。続きがある件には「… 残り n 行 (押すと開く)」が出る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await fixture.stockApi.add("c1", {
    kind: "instruction",
    text: "# 見出し\n\n- 箇条書き\n\n`コード` と **強調**",
    quote: {
      kind: "conversation",
      mode: "line",
      text: "引用の一行目\n引用の二行目\n引用の三行目",
      start: { seq: 2, line: 0, col: 0 },
      end: { seq: 2, line: 2, col: 4 },
    },
  });
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  fireEvent.click(await screen.findByRole("button", { name: "ストック (1 件)" }));
  const closed = screen.getByRole("button", { expanded: false });
  expect(closed.textContent).toBe("!指示会話引用の一行目見出し… 残り 6 行 (押すと開く)");
  fireEvent.click(closed);
  const opened = screen.getByRole("button", { expanded: true });
  expect(opened.textContent).toContain("引用の一行目\n引用の二行目\n引用の三行目");
  expect(within(opened).getByText("見出し")).toBeVisible();
  expect(within(opened).getByText("箇条書き")).toBeVisible();
  expect(within(opened).getByText("コード")).toBeVisible();
  expect(within(opened).getByText("強調")).toBeVisible();
  expect(within(opened).getByText("押すと畳む")).toBeVisible();
  fireEvent.click(opened);
  expect(screen.getByRole("button", { expanded: false }).textContent).toBe(
    "!指示会話引用の一行目見出し… 残り 6 行 (押すと開く)",
  );
});

it("（US-020）スマホのストックのシートで 2 件を続けて押すと両方が開いたまま残り、シートを閉じて開き直すと両方とも畳まれる", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await fixture.stockApi.add("c1", {
    kind: "instruction",
    text: "一件目",
    quote: { kind: "terminal", mode: "line", text: "引用一" },
  });
  await fixture.stockApi.add("c1", {
    kind: "question",
    text: "二件目",
    quote: { kind: "terminal", mode: "line", text: "引用二" },
  });
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  fireEvent.click(await screen.findByRole("button", { name: "ストック (2 件)" }));
  const closed = screen.getAllByRole("button", { expanded: false });
  expect(closed).toHaveLength(2);
  fireEvent.click(closed[0]!);
  fireEvent.click(closed[1]!);
  expect(screen.getAllByRole("button", { expanded: true })).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "閉じる" }));
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  fireEvent.click(await screen.findByRole("button", { name: "ストック (2 件)" }));
  expect(screen.getAllByRole("button", { expanded: false })).toHaveLength(2);
});

it("残りの無い会話を取り下げると、確かめずに取り下げて一覧へ戻り、「会話を取り下げました。一覧の完了のカラムから開けます」を出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  const navigation = createMemoryNavigation("/conversations/c1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });

  fireEvent.click(await screen.findByRole("button", { name: "この会話" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "会話を取り下げる" }));
  });

  expect(fixture.lifecycle.withdraw.mock.calls).toEqual([["c1", false]]);
  expect(vi.mocked(fixture.services.flash).mock.calls).toEqual([
    ["会話を取り下げました。一覧の完了のカラムから開けます"],
  ]);
  expect(navigation.current()).toBe("/");
});

it.each([
  {
    label: "worktree を消した",
    worktree: {
      name: "chat-1",
      result: "removed" as const,
      message: null,
      keptBranch: null,
    },
    expected: "会話を取り下げ、worktree chat-1 を消しました。一覧の完了のカラムから開けます",
  },
  {
    label: "worktree を消してブランチを残した",
    worktree: {
      name: "chat-1",
      result: "removed" as const,
      message: null,
      keptBranch: { name: "chat-1", message: "取り下げではブランチを残します" },
    },
    expected:
      "会話を取り下げ、worktree chat-1 を消しました。ブランチ chat-1 は残しました: 取り下げではブランチを残します。一覧の完了のカラムから開けます",
  },
  {
    label: "worktree を残した",
    worktree: {
      name: "chat-1",
      result: "blocked" as const,
      message: "未コミットの変更があるため消していません (a.ts)",
      keptBranch: null,
    },
    expected:
      "会話を取り下げました。worktree chat-1 は残しました: 未コミットの変更があるため消していません (a.ts)",
  },
  {
    label: "worktree を消せるか確かめられなかった",
    worktree: {
      name: "chat-1",
      result: "unknown" as const,
      message: null,
      keptBranch: null,
    },
    expected: "会話を取り下げました。worktree chat-1 を消せるか確かめられなかったので残しました",
  },
])(
  "（US-076）取り下げの結果が $label のとき、メッセージを変える",
  async ({ worktree, expected }) => {
    const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
    fixture.lifecycle.withdraw.mockResolvedValueOnce({ stageChangedAt: 1, worktree });
    await open(fixture);

    fireEvent.click(screen.getByRole("button", { name: "この会話" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "会話を取り下げる" }));
    });

    expect(vi.mocked(fixture.services.flash).mock.calls).toEqual([[expected]]);
  },
);

it("会話を取り下げるときに残りを確かめられないと、「この会話」のシートを閉じて失敗の文を出し、会話に留まる", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.lifecycle.remaining.mockRejectedValueOnce(new Error("サーバーにつながりません"));
  await open(fixture);

  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "会話を取り下げる" }));
  });

  expect({
    sheets: screen.queryAllByRole("dialog").length,
    message: screen.getByRole("alert").textContent,
  }).toEqual({ sheets: 0, message: "サーバーにつながりません" });
});

it("作業中で残りのある会話を取り下げると、残りを並べたシートを出し、「AI を止めて、この会話を取り下げる」で止めて取り下げる", async () => {
  const fixture = conversationFixture(snapshot({ runState: "working" }), [
    userMessage(1, "始めて"),
  ]);
  fixture.lifecycle.remaining.mockResolvedValue({
    runState: "working",
    remaining: {
      uncommitted: { ok: true, items: ["src/a.ts", "src/b.ts"], more: 1 },
      unpushed: { ok: true, count: 2, upstream: false },
      stock: { questions: 1, instructions: 2 },
      runningThreads: [{ id: "t1", title: "期限の質問", runState: "working" }],
    },
    git: true,
  });
  await open(fixture);

  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "会話を取り下げる" }));
  });
  const sheet = screen.getByRole("dialog", { name: "会話を取り下げますか?" });
  expect(
    within(within(sheet).getByRole("list", { name: "残っているもの" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "AI の作業作業中です。完了にするか取り下げると止めます",
    "未コミットの変更3 件 (src/a.ts ほか 2 件)",
    "未 push のコミット2 件 (上流のブランチなし)",
    "未送信のストック質問 1 件、指示 2 件",
    "動いているスレッド1 件 (期限の質問)。完了にするか取り下げると止めます",
  ]);
  await act(async () => {
    fireEvent.click(
      within(sheet).getByRole("button", { name: "AI を止めて、この会話を取り下げる" }),
    );
  });

  expect(fixture.lifecycle.withdraw.mock.calls).toEqual([["c1", true]]);
});

it("スレッドの会話で「閉じるだけ」を押すと、スレッドを閉じて元の会話へ戻り、「スレッドを閉じました。元の箇所の印から開けます」を出す", async () => {
  const fixture = conversationFixture(snapshot({ id: "t1", kind: "thread" }), [
    userMessage(1, "期限は延ばせますか?"),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1?thread=t1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="t1"
          tail={false}
          parent="c1"
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });

  await act(async () => {
    fireEvent.click(within(await threadBar()).getByRole("button", { name: "閉じるだけ" }));
  });

  expect(fixture.stockApi.close.mock.calls).toEqual([["t1"]]);
  expect(vi.mocked(fixture.services.flash).mock.calls).toEqual([
    ["スレッドを閉じました。元の箇所の印から開けます"],
  ]);
  expect(navigation.current()).toBe("/conversations/c1");
});

it("スレッドの会話で「確定事項をまとめて終える」を押すと、そのスレッドの確定事項の案を求める", async () => {
  const fixture = conversationFixture(snapshot({ id: "t1", kind: "thread" }), [
    userMessage(1, "期限は延ばせますか?"),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1?thread=t1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="t1"
          tail={false}
          parent="c1"
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });

  await act(async () => {
    fireEvent.click(
      within(await threadBar()).getByRole("button", { name: "確定事項をまとめて終える" }),
    );
  });

  expect(fixture.stockApi.propose.mock.calls).toEqual([["t1"]]);
});

it("会話を開いているあいだにスレッドの変化が届くと、スレッドを読み直して「この会話」のシートのスレッドの件数を変える", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  const receivers = new Map<string, (message?: ServerMessage) => void>();
  fixture.services.stock.watch = (id, receive) => {
    receivers.set(id, receive);
    return () => {};
  };
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  expect(screen.getByRole("button", { name: "スレッド (0 件)" })).toBeTruthy();
  fixture.stockApi.threads.mockResolvedValue([
    {
      id: "t1",
      title: "期限の質問",
      stockId: "stock-1",
      quote: { kind: "terminal", mode: "line", text: "期限" },
      runState: "working",
      closedAt: null,
      lastActivityAt: null,
      latestAnswer: null,
      unread: false,
    },
  ]);

  await act(async () => {
    receivers.get("c1")!({
      topic: "conversation:c1",
      seq: 1,
      type: "changed",
      payload: { parts: ["threads"] },
    });
  });

  expect(await screen.findByRole("button", { name: "スレッド (1 件)" })).toBeTruthy();
});

const threadBar = () => screen.findByRole("group", { name: "スレッドを終える操作" });
const listedThread = (id: string, changes: Partial<Thread> = {}): Thread => ({
  id,
  title: id,
  stockId: `stock-${id}`,
  quote: { kind: "terminal", mode: "line", text: "引用" },
  runState: "idle",
  closedAt: null,
  lastActivityAt: null,
  latestAnswer: null,
  unread: false,
  ...changes,
});
const stockItem = (id: string, state: StockItem["state"] = "stocked"): StockItem => ({
  id,
  conversationId: "c1",
  kind: "instruction",
  text: `指示 ${id}`,
  images: [],
  quote: { kind: "terminal", mode: "line", text: "引用" },
  state,
  stale: false,
  sentAt: null,
  sentSeq: null,
  thread: null,
});
const openingQuestion = (seq: number, quote: string, text: string): Event =>
  ({
    type: "user_message",
    payload: {
      text: `次の箇所について質問です。\n\n> ${quote}\n\n${text}`,
      images: [],
      origin: "stock",
    },
    seq,
    createdAt: seq * 1000,
  }) as Event;
async function openThreadScreen(fixture: ReturnType<typeof conversationFixture>) {
  const navigation = createMemoryNavigation("/conversations/c1?thread=t1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="t1"
          tail={false}
          parent="c1"
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });
  await screen.findByRole("textbox", { name: "返事" });
  return navigation;
}

it("（US-081）スマホのスレッドのシートに、進行中と終了のまとまりで新しい順に並び、終えたスレッドを押すとそのスレッドの会話を開く", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.threads.mockResolvedValue([
    listedThread("t1", {
      title: "期限の質問",
      latestAnswer: "30 分です",
      unread: true,
      lastActivityAt: 40_000,
    }),
    listedThread("t2", { title: "在庫の質問", closedAt: 99_000 }),
    listedThread("t3", { title: "返金の質問", runState: "failed", lastActivityAt: 100_000 }),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });
  fireEvent.click(await screen.findByRole("button", { name: "この会話" }));
  fireEvent.click(await screen.findByRole("button", { name: "スレッド (3 件)" }));
  const sheet = screen.getByRole("dialog", { name: "スレッド" });
  const rows = [...sheet.children].slice(1).map((row) => row.textContent);

  fireEvent.click(within(sheet).getByRole("button", { name: /在庫の質問/ }));

  expect({ rows, opened: navigation.current() }).toEqual({
    rows: [
      "進行中 2",
      "失敗 0秒前 返金の質問 引用 回答の前に失敗しました。開くと理由が出ます",
      "返事待ち ● 新しい回答 1分前 期限の質問 引用 AI 30 分です",
      "終了 1",
      "✓ 在庫の質問 1秒前",
    ],
    opened: "/conversations/c1?thread=t2",
  });
});

async function openThreadSheet(fixture: ReturnType<typeof conversationFixture>) {
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          services={fixture.services}
          navigation={createMemoryNavigation("/conversations/c1")}
        />
      </SWRConfig>,
    );
  });
  fireEvent.click(await screen.findByRole("button", { name: "この会話" }));
  fireEvent.click(await screen.findByRole("button", { name: /^スレッド(?: \(\d+ 件\))?$/ }));
  return screen.getByRole("dialog", { name: "スレッド" });
}
const sheetRows = (sheet: HTMLElement) =>
  [...sheet.children].slice(1).map((row) => row.textContent);

it.each([
  {
    name: "読み込み中は「読み込み中」の行",
    threads: () => new Promise<Thread[]>(() => {}),
    rows: ["読み込み中"],
  },
  {
    name: "読み込めなければ失敗の文の 1 行目だけ",
    threads: async (): Promise<Thread[]> => {
      throw new Error("スレッドの一覧を読めませんでした\n詳細");
    },
    rows: ["スレッドの一覧を読めませんでした"],
  },
])("スマホのスレッドのシートは、$name を出す", async ({ threads, rows }) => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.threads.mockImplementation(threads);

  const sheet = await openThreadSheet(fixture);

  expect(sheetRows(sheet)).toEqual(rows);
});

it("スマホのスレッドのシートは、並べたスレッドの読み直しに失敗しても、一覧を残して失敗の文の 1 行目を足す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  const receivers: ((message?: ServerMessage) => void)[] = [];
  fixture.services.stock.watch = (_id, receive) => {
    receivers.push(receive);
    return () => {};
  };
  fixture.stockApi.threads.mockResolvedValueOnce([
    listedThread("t1", { title: "期限の質問", closedAt: 99_000 }),
  ]);
  const sheet = await openThreadSheet(fixture);
  fixture.stockApi.threads.mockRejectedValueOnce(new Error("つながりません\n詳細"));

  await act(async () => {
    receivers.forEach((receive) =>
      receive({ type: "changed", payload: { parts: ["threads"] } } as ServerMessage),
    );
  });

  expect(sheetRows(sheet)).toEqual(["終了 1", "✓ 期限の質問 1秒前", "つながりません"]);
});

it("（US-081）スマホで終えたスレッドを開くと、操作の段を出さずに入力欄の案内を「続きを書くと再開します」にし、書いて送るとそのスレッドに届く", async () => {
  const fixture = conversationFixture(snapshot({ id: "t1", kind: "thread", closedAt: 50 }), [
    userMessage(1, "期限は延ばせますか?"),
  ]);
  await openThreadScreen(fixture);
  const placeholder = replyBox().placeholder;
  const bar = screen.queryByRole("group", { name: "スレッドを終える操作" });

  fireEvent.change(replyBox(), { target: { value: "続きです" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  expect({
    placeholder,
    bar,
    sent: fixture.api.send.mock.calls.map(([id, body]) => [id, body.text]),
  }).toEqual({ placeholder: "続きを書くと再開します", bar: null, sent: [["t1", "続きです"]] });
});

it("（US-081）スマホのスレッドの会話で「確定事項をまとめて終える」と「閉じるだけ」を画面の下から押せ、返信を書いているあいだはその段が隠れる", async () => {
  const fixture = conversationFixture(snapshot({ id: "t1", kind: "thread" }), [
    userMessage(1, "期限は延ばせますか?"),
  ]);
  await openThreadScreen(fixture);
  const shown = within(await threadBar())
    .getAllByRole("button")
    .map((button) => button.textContent);

  act(() => replyBox().focus());
  const typing = screen.queryByRole("group", { name: "スレッドを終える操作" });
  act(() => replyBox().blur());
  await act(async () => {
    fireEvent.click(within(await threadBar()).getByRole("button", { name: "閉じるだけ" }));
  });

  expect({ shown, typing, closed: fixture.stockApi.close.mock.calls }).toEqual({
    shown: ["確定事項をまとめて終える", "閉じるだけ"],
    typing: null,
    closed: [["t1"]],
  });
});

it("スレッドの会話の操作の段は、AI が動いているあいだ確定事項の案が届いていても「閉じるだけ」だけを出す", () => {
  expect(threadActionRow({ closed: false, moving: true, proposal: true, typing: false })).toEqual([
    "close",
  ]);
});

it("（US-081）スマホの会話で、閉じていないスレッドがあるときは、入力欄の上に進行中と終了を合わせたスレッドの数の帯が出る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.threads.mockResolvedValue([
    listedThread("t1", { runState: "waiting_answer", unread: true }),
    listedThread("t2", { unread: true }),
    listedThread("t3", { closedAt: 50 }),
  ]);

  await open(fixture);

  const band = screen.getByRole("button", { name: "スレッド 3 件。スレッドの一覧を開く" });
  expect({
    text: band.textContent,
    aboveComposer: Boolean(
      band.compareDocumentPosition(replyBox()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
  }).toEqual({ text: "スレッド3 件›", aboveComposer: true });
});

it("（US-081）スマホの会話でスレッドを一度も読めていないときは件数を出さずに帯を出し、押すと読み込みに失敗した一覧のシートを開く", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.threads.mockRejectedValue(new Error("スレッドの一覧を読めませんでした\n詳細"));

  await open(fixture);
  const band = screen.getByRole("button", { name: "スレッド。スレッドの一覧を開く" });
  const text = band.textContent;
  fireEvent.click(band);
  const sheet = screen.getByRole("dialog", { name: "スレッド" });

  await waitFor(() => expect(sheetRows(sheet)).toEqual(["スレッドの一覧を読めませんでした"]));
  expect(text).toBe("スレッド›");
});

it("（US-081）スマホの会話で、スレッドの一覧を読めたうえで閉じていないスレッドが 0 件のときは、スレッドの帯が出ない。終了したスレッドだけのときも出ない。送っていないストックがあるときは、ストックの帯だけを出す", async () => {
  const closed = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  closed.stockApi.threads.mockResolvedValue([
    listedThread("t1", { closedAt: 10, runState: "failed", unread: true }),
    listedThread("t2", { closedAt: 20 }),
  ]);
  await open(closed);
  const closedBands = {
    thread: screen.queryByRole("button", { name: /^スレッド/ }),
    stock: screen.queryByRole("button", { name: /^ストック/ }),
  };
  cleanup();

  const empty = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  await open(empty);
  const emptyBands = {
    thread: screen.queryByRole("button", { name: /^スレッド/ }),
    stock: screen.queryByRole("button", { name: /^ストック/ }),
  };
  cleanup();

  const stocked = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  stocked.stockItems.push(stockItem("s1"));
  stocked.stockApi.threads.mockResolvedValue([listedThread("t1", { closedAt: 10 })]);
  await open(stocked);
  const stockOnly = {
    thread: screen.queryByRole("button", { name: /^スレッド/ }),
    stock: screen.getByRole("button", { name: "ストック 1 件。ストックの一覧を開く" }).textContent,
  };

  expect({ closedBands, emptyBands, stockOnly }).toEqual({
    closedBands: { thread: null, stock: null },
    emptyBands: { thread: null, stock: null },
    stockOnly: { thread: null, stock: "ストック 1 件›" },
  });
});

it("（US-081）スマホの会話で入力欄にフォーカスするとスレッドとストックの帯が隠れ、フォーカスが外れると出る。本文の文字を選んでいるあいだも隠れる", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "期限を決めて"),
    assistantText(2, "期限は **30 分** です"),
  ]);
  fixture.stockApi.threads.mockResolvedValue([listedThread("t1")]);
  fixture.stockItems.push(stockItem("s1"));
  const threadName = "スレッド 1 件。スレッドの一覧を開く";
  const stockName = "ストック 1 件。ストックの一覧を開く";
  await open(fixture);
  const initial = screen.getByRole("button", { name: threadName });
  const initialStock = screen.getByRole("button", { name: stockName });

  act(() => replyBox().focus());
  const focused = {
    thread: screen.queryByRole("button", { name: threadName }),
    stock: screen.queryByRole("button", { name: stockName }),
  };
  act(() => replyBox().blur());
  const blurred = {
    thread: screen.getByRole("button", { name: threadName }).textContent,
    stock: screen.getByRole("button", { name: stockName }).textContent,
  };
  selectText("30 分", 0, 4);
  await screen.findByText(/^選んだ範囲/);
  const selected = {
    thread: screen.queryByRole("button", { name: threadName }),
    stock: screen.queryByRole("button", { name: stockName }),
  };

  expect({
    initial: [initial.textContent, initialStock.textContent],
    focused,
    blurred,
    selected,
  }).toEqual({
    initial: ["スレッド1 件›", "ストック 1 件›"],
    focused: { thread: null, stock: null },
    blurred: { thread: "スレッド1 件›", stock: "ストック 1 件›" },
    selected: { thread: null, stock: null },
  });
});

it("（US-081）スマホの会話の「…」のシートの「スレッド (n 件)」は進行中と終了を合わせた数にし、一度も読めていないときは件数を出さずに「スレッド」と出す", async () => {
  const loaded = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  loaded.stockApi.threads.mockResolvedValue([
    listedThread("t1"),
    listedThread("t2"),
    listedThread("t3", { closedAt: 10 }),
  ]);
  await open(loaded);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  const counted = screen.getByRole("button", { name: "スレッド (3 件)" });
  cleanup();

  const unknown = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  unknown.stockApi.threads.mockImplementation(() => new Promise<Thread[]>(() => {}));
  await open(unknown);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  const unread = screen.getByRole("button", { name: "スレッド" });

  expect({ counted: counted.textContent, unread: unread.textContent }).toEqual({
    counted: "スレッド (3 件)",
    unread: "スレッド",
  });
});

it("（US-081）スマホのスレッドの会話の画面には、スレッドとストックの帯が出ない", async () => {
  const normal = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  normal.stockApi.threads.mockResolvedValue([listedThread("t1")]);
  normal.stockItems.push(stockItem("s1"));
  await open(normal);
  const normalBand = screen.getByRole("button", { name: "スレッド 1 件。スレッドの一覧を開く" });
  const normalStock = screen.getByRole("button", {
    name: "ストック 1 件。ストックの一覧を開く",
  });
  cleanup();

  const thread = conversationFixture(snapshot({ id: "t1", kind: "thread" }), [
    userMessage(1, "期限は延ばせますか?"),
  ]);
  thread.stockApi.threads.mockResolvedValue([listedThread("t1")]);
  thread.stockItems.push(stockItem("s1"));
  await openThreadScreen(thread);
  const bar = await threadBar();
  const threadBands = {
    thread: screen.queryByRole("button", { name: /^スレッド/ }),
    stock: screen.queryByRole("button", { name: /^ストック/ }),
  };

  expect({
    normal: [normalBand.textContent, normalStock.textContent],
    bar: bar.textContent,
    threadBands,
  }).toEqual({
    normal: ["スレッド1 件›", "ストック 1 件›"],
    bar: "確定事項をまとめて終える閉じるだけ",
    threadBands: { thread: null, stock: null },
  });
});

it("（US-081）スマホの会話で、前は読めていたスレッドとストックの一覧の読み直しに失敗しても、前の件数を帯に出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  const receivers: ((message?: ServerMessage) => void)[] = [];
  fixture.services.stock.watch = (_id, receive) => {
    receivers.push(receive);
    return () => {};
  };
  fixture.stockItems.push(stockItem("s1"), stockItem("s2"));
  fixture.stockApi.threads.mockResolvedValueOnce([
    listedThread("t1", { runState: "waiting_answer", unread: true }),
    listedThread("t2", { closedAt: 50 }),
  ]);
  const threadName = "スレッド 2 件。スレッドの一覧を開く";
  const stockName = "ストック 2 件。ストックの一覧を開く";
  await open(fixture);
  const before = {
    thread: screen.getByRole("button", { name: threadName }).textContent,
    stock: screen.getByRole("button", { name: stockName }).textContent,
  };
  fixture.stockApi.threads.mockRejectedValueOnce(new Error("つながりません"));
  fixture.stockApi.list.mockRejectedValueOnce(new Error("つながりません"));

  await act(async () => {
    receivers.forEach((receive) =>
      receive({ type: "changed", payload: { parts: ["threads"] } } as ServerMessage),
    );
  });
  const after = {
    thread: screen.getByRole("button", { name: threadName }).textContent,
    stock: screen.getByRole("button", { name: stockName }).textContent,
  };

  expect({
    before,
    after,
    calls: [fixture.stockApi.threads.mock.calls.length, fixture.stockApi.list.mock.calls.length],
  }).toEqual({
    before: { thread: "スレッド2 件›", stock: "ストック 2 件›" },
    after: { thread: "スレッド2 件›", stock: "ストック 2 件›" },
    calls: [2, 2],
  });
});

it("（US-081）スマホの会話の入力欄の上に、スレッドの帯とストックの帯が並び、送っていないストックの件数が出る。ストックの帯を押すとストックの一覧のシートが開く", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.threads.mockResolvedValue([listedThread("t1")]);
  fixture.stockItems.push(stockItem("s1"));
  await open(fixture);

  const thread = screen.getByRole("button", { name: "スレッド 1 件。スレッドの一覧を開く" });
  const stock = screen.getByRole("button", { name: "ストック 1 件。ストックの一覧を開く" });
  const layout = {
    aboveComposer: Boolean(
      thread.compareDocumentPosition(replyBox()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
    threadBeforeStock: Boolean(
      thread.compareDocumentPosition(stock) & Node.DOCUMENT_POSITION_FOLLOWING,
    ),
  };
  fireEvent.click(stock);
  const sheet = screen.getByRole("dialog", { name: "ストック 1 件" });

  expect({
    thread: thread.textContent,
    stock: stock.textContent,
    layout,
    listed: within(sheet).getByText("指示 s1").textContent,
  }).toEqual({
    thread: "スレッド1 件›",
    stock: "ストック 1 件›",
    layout: { aboveComposer: true, threadBeforeStock: true },
    listed: "指示 s1",
  });
});

it("（US-081）スマホの会話で、スレッドとストックの両方があるときは、スレッドを左、ストックを右に同じ幅で並べ、間を 1px の線で分ける", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.threads.mockResolvedValue([
    listedThread("t1", { runState: "waiting_answer", unread: true }),
    listedThread("t2", { unread: true }),
  ]);
  fixture.stockItems.push(stockItem("s1"), stockItem("s2"));
  await open(fixture);

  const thread = screen.getByRole("button", { name: "スレッド 2 件。スレッドの一覧を開く" });
  const stock = screen.getByRole("button", { name: "ストック 2 件。ストックの一覧を開く" });
  const divider = thread.nextElementSibling;

  expect({
    thread: thread.textContent,
    stock: stock.textContent,
    layout: {
      sameRow: thread.parentElement === stock.parentElement,
      threadBeforeStock: Boolean(
        thread.compareDocumentPosition(stock) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
      divider: Boolean(
        divider?.classList.contains("w-px") && divider.classList.contains("bg-line"),
      ),
      between: divider?.nextElementSibling === stock,
    },
    columns: [thread, stock].map((button) => ({
      flex: button.classList.contains("flex-1"),
      minWidth: button.classList.contains("min-w-0"),
    })),
  }).toEqual({
    thread: "スレッド2 件›",
    stock: "ストック 2 件›",
    layout: { sameRow: true, threadBeforeStock: true, divider: true, between: true },
    columns: [
      { flex: true, minWidth: true },
      { flex: true, minWidth: true },
    ],
  });
});

it("（US-081）スマホの会話で、スレッドの一覧を読めていないときでも、送っていないストックがあるときはスレッドとストックの帯を並べる", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.threads.mockImplementation(() => new Promise<Thread[]>(() => {}));
  fixture.stockItems.push(stockItem("s1"));
  await open(fixture);

  const thread = screen.getByRole("button", { name: "スレッド。スレッドの一覧を開く" });
  const stock = screen.getByRole("button", { name: "ストック 1 件。ストックの一覧を開く" });

  expect({
    thread: thread.textContent,
    stock: stock.textContent,
    sameRow: thread.parentElement === stock.parentElement,
  }).toEqual({ thread: "スレッド›", stock: "ストック 1 件›", sameRow: true });
});

it("（US-081）スマホの会話のストックの帯は、送ったストックと取り消したストックを数えない", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockItems.push(
    stockItem("s1", "stocked"),
    stockItem("s2", "stocked"),
    stockItem("s3", "sent"),
    stockItem("s4", "cancelled"),
  );
  await open(fixture);

  const band = screen.getByRole("button", { name: "ストック 2 件。ストックの一覧を開く" });

  expect(band.textContent).toBe("ストック 2 件›");
});

it("（US-081）スマホの会話で、ストックの一覧を一度も読めていないときはストックの帯を出さない", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  fixture.stockApi.list.mockImplementation(() => new Promise<StockItem[]>(() => {}));
  fixture.stockApi.threads.mockResolvedValue([listedThread("t1")]);
  await open(fixture);

  const shown = screen.getByRole("button", {
    name: "スレッド 1 件。スレッドの一覧を開く",
  }).textContent;
  const stock = screen.queryByRole("button", { name: /^ストック/ });

  expect({ shown, stock }).toEqual({ shown: "スレッド1 件›", stock: null });
});

it("（US-081）スマホの会話で、送っていないストックが 0 件のときはストックの帯を出さず、スレッドの帯とストックの帯の両方が出ないときは帯を出さない。スレッドの帯だけ、ストックの帯だけのときは、その帯を幅いっぱいの 1 段で出す", async () => {
  const threadOnly = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  threadOnly.stockApi.threads.mockResolvedValue([listedThread("t1")]);
  threadOnly.stockItems.push(stockItem("s1", "sent"), stockItem("s2", "cancelled"));
  await open(threadOnly);
  const threadBandButton = screen.getByRole("button", {
    name: "スレッド 1 件。スレッドの一覧を開く",
  });
  const threadOnlyShown = {
    text: threadBandButton.textContent,
    fullWidth: threadBandButton.classList.contains("w-full"),
    stock: screen.queryByRole("button", { name: /^ストック/ }),
  };
  cleanup();

  const stockOnly = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  stockOnly.stockItems.push(stockItem("s1"));
  await open(stockOnly);
  const stockBandButton = screen.getByRole("button", {
    name: "ストック 1 件。ストックの一覧を開く",
  });
  const stockOnlyShown = {
    text: stockBandButton.textContent,
    fullWidth: stockBandButton.classList.contains("w-full"),
    thread: screen.queryByRole("button", { name: /^スレッド/ }),
  };
  cleanup();

  const empty = conversationFixture(snapshot(), [userMessage(1, "期限を決めて")]);
  empty.stockItems.push(stockItem("s1", "sent"));
  await open(empty);
  const noBands = {
    thread: screen.queryByRole("button", { name: /^スレッド/ }),
    stock: screen.queryByRole("button", { name: /^ストック/ }),
  };

  expect({ threadOnlyShown, stockOnlyShown, noBands }).toEqual({
    threadOnlyShown: { text: "スレッド1 件›", fullWidth: true, stock: null },
    stockOnlyShown: { text: "ストック 1 件›", fullWidth: true, thread: null },
    noBands: { thread: null, stock: null },
  });
});

const questionItem = (text: string): StockItem => ({
  id: "stock-t1",
  conversationId: "c1",
  kind: "question",
  text,
  images: [],
  quote: {
    kind: "conversation",
    mode: "line",
    text: "期限は 30 分\n延長は無い\n三行目",
    start: { seq: 3, line: 0, col: 0 },
    end: { seq: 3, line: 2, col: 3 },
  },
  state: "sent",
  stale: false,
  sentAt: 1,
  sentSeq: null,
  thread: { id: "t1", title: "期限の質問", runState: "idle", closed: false },
});
function threadWithParent(
  items: StockItem[],
  question: string,
  quote: StockItem["quote"] = questionItem("").quote,
) {
  const thread = snapshot({ id: "t1", kind: "thread", title: "期限の質問" });
  const fixture = conversationFixture(thread, [
    openingQuestion(1, "期限は 30 分", question),
    assistantText(2, "延ばせます"),
  ]);
  const parent = snapshot({ title: "予約の会話" });
  fixture.api.get.mockImplementation(async (id: string) =>
    structuredClone(id === "c1" ? parent : thread),
  );
  fixture.stockApi.list.mockResolvedValue(items);
  fixture.stockApi.threads.mockResolvedValue([
    listedThread("t1", { stockId: "stock-t1", quote, lastActivityAt: 40_000 }),
  ]);
  return fixture;
}
const youBubbles = () =>
  [...document.querySelectorAll("main [id^='event-']")]
    .filter((event) => event.classList.contains("items-end"))
    .flatMap((event) =>
      [...event.children].filter((child) => child.classList.contains("bg-raised")),
    );

it("（US-081）スマホでスレッドの会話を開くと、本文の先頭に状況・質問・元の会話の引用の見出しを出し、見出しと同じ最初の発言は並べず、「元の箇所へ」で元の会話の引用した箇所を開く", async () => {
  const fixture = threadWithParent([questionItem("期限は延ばせますか?")], "延ばせますか?");
  const navigation = await openThreadScreen(fixture);
  const head = await screen.findByRole("region", { name: "スレッドの見出し" });
  await within(head).findByText("元の会話: 予約の会話");
  const text = head.textContent;
  const bubbles = youBubbles().length;

  fireEvent.click(within(head).getByRole("button", { name: "元の箇所へ" }));

  expect({ text, bubbles, opened: navigation.current() }).toEqual({
    text: "返事待ち1分前期限は延ばせますか?元の会話: 予約の会話元の箇所へ期限は 30 分\n延長は無い",
    bubbles: 0,
    opened: "/conversations/c1?seq=3",
  });
});

it("スマホのスレッドの見出しの経過は、スレッドの状況が変わると、元の会話のスレッドの一覧を読み直して新しい最後の動きから数える", async () => {
  const fixture = threadWithParent([questionItem("期限は延ばせますか?")], "延ばせますか?");
  await openThreadScreen(fixture);
  const head = await screen.findByRole("region", { name: "スレッドの見出し" });
  await within(head).findByText("1分前");
  fixture.stockApi.threads.mockResolvedValue([
    listedThread("t1", { stockId: "stock-t1", lastActivityAt: 95_000 }),
  ]);
  const parent = await fixture.api.get("c1");
  const working = await fixture.api.get("t1");
  working.conversation.runState = "working";
  fixture.api.get.mockImplementation(async (id: string) =>
    structuredClone(id === "c1" ? parent : working),
  );

  await act(async () => {
    fixture.stores.get("t1")!.receive({
      type: "state",
      topic: "conversation:t1",
      seq: 3,
      payload: { run_state: "working", stop_reason: null, resets_at: null },
    });
  });

  await waitFor(() => expect(head.firstElementChild?.textContent).toBe("作業中5秒前"));
});

it("スマホのスレッドの見出しの経過は、作業中のまま記録が届いて読んだ位置の保存が済むと、元の会話のスレッドの一覧を読み直して新しい最後の動きから数える", async () => {
  const fixture = threadWithParent([questionItem("期限は延ばせますか?")], "延ばせますか?");
  const parent = await fixture.api.get("c1");
  const working = await fixture.api.get("t1");
  working.conversation.runState = "working";
  working.conversation.lastReadSeq = 2;
  fixture.api.get.mockImplementation(async (id: string) =>
    structuredClone(id === "c1" ? parent : working),
  );
  await openThreadScreen(fixture);
  const head = await screen.findByRole("region", { name: "スレッドの見出し" });
  await within(head).findByText("1分前");
  fixture.stockApi.threads.mockResolvedValue([
    listedThread("t1", { stockId: "stock-t1", lastActivityAt: 95_000 }),
  ]);
  await act(async () => fixture.stores.get("t1")!.receiveEvent(assistantText(3, "調べています")));

  await act(async () => fixture.clock.advance(1000));

  await waitFor(() => expect(head.firstElementChild?.textContent).toBe("作業中6秒前"));
});

it("スマホでファイルの引用から始まったスレッドの「元の箇所へ」は、元の会話から開いたそのファイルの引用した行を開く", async () => {
  const fixture = threadWithParent([], "延ばせますか?", {
    kind: "file",
    mode: "line",
    text: "期限は 30 分",
    path: "src/order/confirm.ts",
    start: { line: 5, col: 0 },
    end: { line: 7, col: 3 },
  });
  const navigation = await openThreadScreen(fixture);
  const head = await screen.findByRole("region", { name: "スレッドの見出し" });

  fireEvent.click(await within(head).findByRole("button", { name: "元の箇所へ" }));

  expect(navigation.current()).toBe("/conversations/c1/file?path=src%2Forder%2Fconfirm.ts&line=5");
});

it("スマホでターミナルの引用から始まったスレッドの見出しには「元の箇所へ」を出さない", async () => {
  const fixture = threadWithParent([], "延ばせますか?", {
    kind: "terminal",
    mode: "line",
    text: "期限は 30 分",
  });
  await openThreadScreen(fixture);
  const head = await screen.findByRole("region", { name: "スレッドの見出し" });
  await within(head).findByText("元の会話: 予約の会話");

  expect({
    quote: within(head).getByText("期限は 30 分").textContent,
    jump: within(head).queryByRole("button", { name: "元の箇所へ" }),
  }).toEqual({ quote: "期限は 30 分", jump: null });
});

it("スマホのスレッドの会話の操作の段のボタンは、応答が届くまで押せず、失敗したら画面の下にサーバーの文を出す", async () => {
  const fixture = conversationFixture(snapshot({ id: "t1", kind: "thread" }), [
    userMessage(1, "期限は延ばせますか?"),
  ]);
  let fail = () => {};
  fixture.stockApi.propose.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () =>
          reject(
            new ConversationApiError(
              409,
              "conflict",
              "スレッドの AI が作業中です。止めるか、終わってから選んでください",
            ),
          );
      }),
  );
  await openThreadScreen(fixture);
  await act(async () => {
    fireEvent.click(
      within(await threadBar()).getByRole("button", { name: "確定事項をまとめて終える" }),
    );
  });
  const pending = within(await threadBar())
    .getAllByRole("button")
    .map((button) => (button as HTMLButtonElement).disabled);

  await act(async () => fail());

  expect({ pending, message: screen.getByRole("alert").textContent }).toEqual({
    pending: [true, true],
    message: "スレッドの AI が作業中です。止めるか、終わってから選んでください",
  });
});

it.each([
  {
    name: "ストックの件を読めなければ、最初の発言から引用を除いた本文",
    items: [],
    question: "延ばせますか?",
    shown: "延ばせますか?",
    overflowing: false,
    bubbles: 0,
  },
  {
    name: "見出しに描くと 3 行に収まらない質問は、見出しに出したうえで最初の発言",
    items: [questionItem("あ".repeat(70))],
    question: "あ".repeat(70),
    shown: "あ".repeat(70),
    overflowing: true,
    bubbles: 1,
  },
])("スマホのスレッドの会話で、$name を並べる", async (row) => {
  const { items, question, shown, overflowing, bubbles } = row;
  const fixture = threadWithParent(items, question);
  fixture.services.observeOverflow = (_element, report) => {
    report(overflowing);
    return () => {};
  };
  await openThreadScreen(fixture);
  const head = await screen.findByRole("region", { name: "スレッドの見出し" });
  await within(head).findByText("元の会話: 予約の会話");

  expect({
    question: head.querySelector("p")?.textContent,
    bubbles: youBubbles().length,
  }).toEqual({ question: shown, bubbles });
});

it("AI が質問を渡すツールを呼ぶと、ツールの行ではなく渡した質問の文が AI の発言と同じ見た目で並び、断られた呼び出しはツールの行で出る", async () => {
  const ask = (seq: number, id: string, texts: string[]) =>
    ({
      type: "tool_use",
      payload: {
        tool_use_id: id,
        name: "mcp__mantra__ask_developer",
        input: { questions: texts.map((text) => ({ text })) },
        parent_tool_use_id: null,
      },
      seq,
      createdAt: seq * 1000,
    }) as Event;
  const result = (seq: number, id: string, isError: boolean) =>
    ({
      type: "tool_result",
      payload: { tool_use_id: id, is_error: isError, content: "", truncated: false, bytes: 0 },
      seq,
      createdAt: seq * 1000,
    }) as Event;
  const fixture = conversationFixture(snapshot({ lastReadSeq: 6 }), [
    userMessage(1, "直して"),
    ask(2, "ask", ["コミットしてよいですか?", "push してよいですか?"]),
    result(3, "ask", false),
    assistantText(4, "確認をお願いします。"),
    ask(5, "refused", ["断られた問い"]),
    result(6, "refused", true),
  ]);

  await open(fixture);
  await screen.findByText("確認をお願いします。");

  const asked = document.getElementById("event-2");
  expect({
    asked: asked?.textContent,
    tools: screen
      .getAllByRole("button")
      .flatMap((button) => (button.textContent?.startsWith("●") ? [button.textContent] : [])),
  }).toEqual({
    asked: "•コミットしてよいですか?•push してよいですか?",
    tools: ["● ask_developer()"],
  });
});

it("確定事項の案が届いたスレッドで「案をストックに入れて終える」を押すと、案の文でスレッドを終えて元の会話へ戻る", async () => {
  const fixture = conversationFixture(snapshot({ id: "t1", kind: "thread" }), [
    {
      type: "user_message",
      payload: { text: "このスレッドで確定した事項を", images: [], origin: "finish_proposal" },
      seq: 1,
      createdAt: 1000,
    } as Event,
    assistantText(2, "期限は 30 分に統一します"),
    {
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
      },
      seq: 3,
      createdAt: 3000,
    } as Event,
  ]);
  const navigation = createMemoryNavigation("/conversations/c1?thread=t1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="t1"
          tail={false}
          parent="c1"
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });

  await act(async () => {
    fireEvent.click(
      within(await threadBar()).getByRole("button", { name: "案をストックに入れて終える" }),
    );
  });

  expect(fixture.stockApi.finish.mock.calls).toEqual([["t1", "期限は 30 分に統一します"]]);
  expect(navigation.current()).toBe("/conversations/c1");
});

const firstInstructionHint =
  "指示を書いて送ると、AI が作業を始めます。入力欄の左の + で、画像とスキルを添えられます。";

it("開発者が始めた会話で最初の指示の取り消しが届くと、本文に最初の指示を促す案内を出し、入力欄を「最初の指示を書く」に替える", async () => {
  const fixture = conversationFixture(snapshot({ kind: "chat" }), [userMessage(1, "在庫を調べて")]);
  await open(fixture);
  const before = {
    placeholder: replyBox().placeholder,
    hint: screen.queryByText(firstInstructionHint) !== null,
  };

  await act(async () =>
    fixture.stores.get("c1")!.receiveEvent({
      type: "retracted",
      payload: { seq: 1, client_id: "first" },
      seq: 2,
      createdAt: 2000,
    }),
  );

  expect({
    before,
    after: {
      placeholder: replyBox().placeholder,
      hint: screen.getByText(firstInstructionHint).tagName,
    },
  }).toEqual({
    before: { placeholder: "返事を書く", hint: false },
    after: { placeholder: "最初の指示を書く", hint: "P" },
  });
});

it("題名が空の会話を開くと、上の帯に「(題名なし)」を出す", async () => {
  const fixture = conversationFixture(snapshot({ title: "" }), [userMessage(1, "")]);

  await open(fixture);

  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("(題名なし)");
});

async function openSkills() {
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "スキル" })));
}

const skillSheetText = () =>
  [...screen.getByRole("dialog", { name: "スキル" }).children]
    .slice(1)
    .map((element) => element.textContent);

it("スキルの一覧が読み込み中と返るあいだは、シートに「スキルを読み込んでいます…」を出して 1 秒ごとに問い合わせ直し、届いた一覧を出す", async () => {
  const fixture = conversationFixture(snapshot({ kind: "chat" }));
  fixture.api.commands
    .mockResolvedValueOnce({ commands: [], loading: true })
    .mockResolvedValueOnce({ commands: [], loading: true })
    .mockResolvedValueOnce({ commands: [{ name: "fix", description: "直す" }], loading: false });
  await open(fixture);
  await openSkills();
  const loading = skillSheetText();

  await act(async () => fixture.clock.advance(1000));
  await act(async () => fixture.clock.advance(1000));

  expect({
    loading,
    loaded: skillSheetText(),
    asked: fixture.api.commands.mock.calls.length,
  }).toEqual({
    loading: ["スキルを読み込んでいます…"],
    loaded: ["/fix"],
    asked: 3,
  });
});

it("スキルのシートは、内部用のコマンド (`__` で始まる名前と workflow-launch-exec) を除き、名前の順に並べる", async () => {
  const fixture = conversationFixture(snapshot({ kind: "chat" }));
  fixture.api.commands.mockResolvedValue({
    commands: [
      { name: "zeta", description: "" },
      { name: "__remote-workflow", description: "" },
      { name: "workflow-launch-exec", description: "" },
      { name: "alpha", description: "" },
    ],
    loading: false,
  });
  await open(fixture);

  await openSkills();

  expect(skillSheetText()).toEqual(["/alpha", "/zeta"]);
});

it("スキルの一覧が 30 秒たっても読み込み中のままだと、シートに「スキルの一覧を読み込めませんでした: 30 秒たっても届きませんでした」を出す", async () => {
  const fixture = conversationFixture(snapshot({ kind: "chat" }));
  fixture.api.commands.mockResolvedValue({ commands: [], loading: true });
  await open(fixture);
  await openSkills();
  for (let second = 0; second < 29; second++) await act(async () => fixture.clock.advance(1000));
  const at29 = skillSheetText();

  await act(async () => fixture.clock.advance(1000));

  expect({ at29, at30: skillSheetText() }).toEqual({
    at29: ["スキルを読み込んでいます…"],
    at30: ["スキルの一覧を読み込めませんでした: 30 秒たっても届きませんでした"],
  });
});

it("スキルの一覧を読み込めないと、シートにサーバーのメッセージを出す", async () => {
  const fixture = conversationFixture(snapshot({ kind: "chat" }));
  fixture.api.commands.mockRejectedValue(
    new ConversationApiError(
      500,
      "commands_failed",
      "スキルの一覧を読み込めませんでした: 設定を読めません",
    ),
  );
  await open(fixture);

  await openSkills();

  expect(skillSheetText()).toEqual(["スキルの一覧を読み込めませんでした: 設定を読めません"]);
});

function sentImages(seq: number, text: string, ids: string[]): Event {
  return {
    type: "user_message",
    payload: {
      text,
      images: ids.map((id) => ({ path: `images/c1/${id}.png`, media_type: "image/png" })),
      origin: "developer",
    },
    seq,
    createdAt: seq * 1000,
  } as Event;
}

function toolUse(seq: number, command: string): Event {
  return {
    type: "tool_use",
    payload: {
      tool_use_id: `t${seq}`,
      name: "Bash",
      input: { command },
      parent_tool_use_id: null,
    },
    seq,
    createdAt: seq * 1000,
  } as Event;
}

function toolResult(seq: number, ids: string[], omitted?: number): Event {
  return {
    type: "tool_result",
    payload: {
      tool_use_id: `t${seq - 1}`,
      content: "",
      is_error: false,
      truncated: false,
      bytes: 0,
      images: ids.map((id) => ({ id, media_type: "image/png" })),
      ...(omitted ? { omitted_images: omitted } : {}),
    },
    seq,
    createdAt: seq * 1000,
  } as Event;
}

function editUse(seq: number, path: string): Event {
  return {
    type: "tool_use",
    payload: {
      tool_use_id: `t${seq}`,
      name: "Edit",
      input: { file_path: path },
      parent_tool_use_id: null,
    },
    seq,
    createdAt: seq * 1000,
  } as Event;
}

function diffEvent(seq: number, path: string, lines: string[]): Event {
  return {
    type: "diff",
    payload: {
      tool_use_id: `t${seq}`,
      path,
      change: "edit",
      hunks: [
        { old_start: 1, old_lines: lines.length, new_start: 1, new_lines: lines.length, lines },
      ],
      content: "",
      truncated: false,
    },
    seq,
    createdAt: seq * 1000,
  } as Event;
}

const diffLines = () =>
  [...document.querySelectorAll(".bg-add, .bg-del")].map((row) =>
    [...row.querySelectorAll("[data-col]:not([data-col-end])")]
      .map((span) => span.textContent ?? "")
      .join(""),
  );

const numberedDiffLines = (count: number) =>
  Array.from({ length: count }, (_, index) => `+line ${index + 1}`);

const stripOf = (element: Element | null | undefined) =>
  element?.getAttribute("aria-label") === "画像の並び"
    ? [...element.querySelectorAll("button")].map((button) => ({
        src: button.querySelector("img")?.getAttribute("src") ?? null,
        number: button.querySelector("[data-image-number]")?.textContent ?? null,
      }))
    : null;

it("（US-081）送った画像は、吹き出しに「画像 k / n」を出さずに、吹き出しのすぐ下に番号を付けて並べる", async () => {
  const fixture = conversationFixture(snapshot(), [sentImages(1, "この画面を見て", ["A", "B"])]);

  await open(fixture);

  const bubble = document.getElementById("event-1")!.children[0];
  expect({ bubble: bubble.textContent, strip: stripOf(bubble.nextElementSibling) }).toEqual({
    bubble: "この画面を見て",
    strip: [
      { src: "/api/conversations/c1/images/A", number: "1" },
      { src: "/api/conversations/c1/images/B", number: "2" },
    ],
  });
});

it("本文が空で画像だけを送った発言は、吹き出しを出さずに、画像の並びだけを出す", async () => {
  const fixture = conversationFixture(snapshot(), [sentImages(1, "", ["A"])]);

  await open(fixture);

  const event = document.getElementById("event-1")!;
  expect({
    next: stripOf(event.children[0]),
    after: event.children[1] ?? null,
  }).toEqual({ next: [{ src: "/api/conversations/c1/images/A", number: "1" }], after: null });
});

it("（US-081）ツールの実行のまとまりは、畳んでいるときは結果の画像の並びと保存できなかった画像の件数の案内を出さず、行の右端に画像の枚数を出し、開くと実行と結果の行の後に画像の並びと案内を出す", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "撮って"),
    toolUse(2, "npx playwright screenshot"),
    toolResult(3, ["a", "b"], 1),
    toolUse(4, "npx playwright screenshot"),
    toolResult(5, ["c"], 1),
  ]);

  await open(fixture);

  const row = screen.getByRole("button", { name: /^● Bash/ });
  const labelSpan = row.children[0]!;
  const countSpan = row.children[1] ?? null;
  const collapsed = {
    expanded: row.getAttribute("aria-expanded"),
    label: labelSpan.textContent,
    count: countSpan?.textContent ?? null,
    rowLayout: ["flex", "justify-between"].map((name) => row.classList.contains(name)),
    labelLayout: ["min-w-0", "truncate"].map((name) => labelSpan.classList.contains(name)),
    countLayout: countSpan?.classList.contains("shrink-0") ?? null,
    strip: stripOf(row.nextElementSibling),
    notice: screen.queryByText("画像 2 件は保存できなかったため表示できません"),
  };

  fireEvent.click(row);

  const body = row.parentElement!.children[1]!;
  const tail = body.lastElementChild!;
  const strip = tail.querySelector('[aria-label="画像の並び"]');
  const notice = tail.querySelector("p");
  const resultLine = screen.getByText("▸ 結果を表示 (画像 2 件)");
  const opened = {
    expanded: row.getAttribute("aria-expanded"),
    count: row.children[1]?.textContent ?? null,
    blocks: [...body.children].slice(0, -1).map((child) => child.textContent),
    strip: stripOf(strip),
    notice: notice?.textContent ?? null,
    stripBeforeNotice:
      strip && notice
        ? (strip.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
        : false,
    indentation: {
      resultLine: resultLine.textContent,
      resultFont: resultLine.closest(".font-mono.text-xs") !== null,
      images: ["pl-[2ch]", "font-mono", "text-xs"].map((name) => tail.classList.contains(name)),
      stripFont: strip?.parentElement
        ? ["font-sans", "text-[16px]", "leading-normal"].map((name) =>
            strip.parentElement!.classList.contains(name),
          )
        : null,
      noticeSans: notice?.classList.contains("font-sans") ?? false,
    },
  };

  fireEvent.click(row);

  const reclosed = {
    expanded: row.getAttribute("aria-expanded"),
    count: row.children[1]?.textContent ?? null,
    strip: stripOf(row.nextElementSibling),
    notice: screen.queryByText("画像 2 件は保存できなかったため表示できません"),
  };

  expect({ collapsed, opened, reclosed }).toEqual({
    collapsed: {
      expanded: "false",
      label: "● Bash(npx playwright screenshot) ほか 1 件",
      count: "画像 3 件",
      rowLayout: [true, true],
      labelLayout: [true, true],
      countLayout: true,
      strip: null,
      notice: null,
    },
    opened: {
      expanded: "true",
      count: "画像 3 件",
      blocks: [
        "● Bash(npx playwright screenshot)",
        "  ▸ 結果を表示 (画像 2 件)",
        "● Bash(npx playwright screenshot)",
        "  ▸ 結果を表示 (画像 1 件)",
      ],
      strip: [
        { src: "/api/conversations/c1/images/a", number: "1" },
        { src: "/api/conversations/c1/images/b", number: "2" },
        { src: "/api/conversations/c1/images/c", number: "3" },
      ],
      notice: "画像 2 件は保存できなかったため表示できません",
      stripBeforeNotice: true,
      indentation: {
        resultLine: "  ▸ 結果を表示 (画像 2 件)",
        resultFont: true,
        images: [true, true, true],
        stripFont: [true, true, true],
        noticeSans: true,
      },
    },
    reclosed: {
      expanded: "false",
      count: "画像 3 件",
      strip: null,
      notice: null,
    },
  });
});

it("（US-081）差分をはさんだツールの結果の画像は、まとまりを開くと実行・結果・差分の行の後に 1 つの並びにまとまり、1 から続けて番号が付き、畳んでも開いても枚数と番号とビューアの並びは変わらない", async () => {
  const fixture = conversationFixture(snapshot(), [
    toolUse(1, "npx playwright screenshot"),
    toolResult(2, ["a"]),
    diffEvent(3, "a.ts", ["-old", "+new"]),
    toolUse(4, "npx playwright screenshot"),
    toolResult(5, ["b"]),
  ]);
  const navigation = await openTracked(fixture);

  const row = screen.getByRole("button", { name: /^● Bash/ });
  const closed = {
    label: row.children[0]?.textContent,
    count: row.children[1]?.textContent ?? null,
    strip: stripOf(row.nextElementSibling),
  };

  fireEvent.click(row);

  const body = row.parentElement!.children[1]!;
  const tail = body.lastElementChild!;
  const opened = {
    blocks: [...body.children].slice(0, -1).map((child) => child.textContent),
    strip: stripOf(tail.querySelector('[aria-label="画像の並び"]')),
    notice: tail.querySelector("p"),
  };
  fireEvent.click(screen.getByRole("button", { name: "画像 2 / 2" }));
  const viewed = navigation.viewer();
  fireEvent.click(row);
  const reclosed = {
    count: row.children[1]?.textContent ?? null,
    strip: stripOf(row.nextElementSibling),
  };
  fireEvent.click(row);
  const reopened = {
    strip: stripOf(screen.getByRole("group", { name: "画像の並び" })),
  };
  fireEvent.click(screen.getByRole("button", { name: "画像 1 / 2" }));
  const viewedFirst = navigation.viewer();

  expect({ closed, opened, viewed, reclosed, reopened, viewedFirst }).toEqual({
    closed: {
      label: "● Bash(npx playwright screenshot) ほか 1 件",
      count: "画像 2 件",
      strip: null,
    },
    opened: {
      blocks: [
        "● Bash(npx playwright screenshot)",
        "  ▸ 結果を表示 (画像 1 件)",
        "a.ts1 -old1 +new",
        "● Bash(npx playwright screenshot)",
        "  ▸ 結果を表示 (画像 1 件)",
      ],
      strip: [
        { src: "/api/conversations/c1/images/a", number: "1" },
        { src: "/api/conversations/c1/images/b", number: "2" },
      ],
      notice: null,
    },
    viewed: {
      images: [
        { url: "/api/conversations/c1/images/a", alt: "画像 1 / 2" },
        { url: "/api/conversations/c1/images/b", alt: "画像 2 / 2" },
      ],
      index: 1,
    },
    reclosed: { count: "画像 2 件", strip: null },
    reopened: {
      strip: [
        { src: "/api/conversations/c1/images/a", number: "1" },
        { src: "/api/conversations/c1/images/b", number: "2" },
      ],
    },
    viewedFirst: {
      images: [
        { url: "/api/conversations/c1/images/a", alt: "画像 1 / 2" },
        { url: "/api/conversations/c1/images/b", alt: "画像 2 / 2" },
      ],
      index: 0,
    },
  });
});

it("（US-081）ツールの実行のまとまりを開くと、実行・結果・差分・許可の答えの後に画像の並びと保存できなかった画像の案内が出る", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    toolResult(3, ["a"], 1),
    diffEvent(4, "src/order/reserve.ts", ["-old", "+new"]),
    {
      type: "permission_decision",
      payload: { request_id: "r1", behavior: "allow" },
      seq: 5,
      createdAt: 5000,
    } as Event,
  ]);
  const navigation = await openTracked(fixture);

  const row = screen.getByRole("button", { name: /^● Edit/ });
  const collapsed = {
    count: row.children[1]?.textContent ?? null,
    strip: stripOf(row.nextElementSibling),
    notice: screen.queryByText("画像 1 件は保存できなかったため表示できません"),
  };
  fireEvent.click(row);
  const body = row.parentElement!.children[1]!;
  const tail = body.lastElementChild!;
  const opened = {
    blocks: [...body.children].slice(0, -1).map((child) => child.textContent),
    strip: stripOf(tail.querySelector('[aria-label="画像の並び"]')),
    notice: tail.querySelector("p")?.textContent ?? null,
    noticeAfterStrip: (() => {
      const strip = tail.querySelector('[aria-label="画像の並び"]');
      const notice = tail.querySelector("p");
      return strip && notice
        ? (strip.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
        : false;
    })(),
  };
  fireEvent.click(screen.getByRole("button", { name: "画像 1 / 1" }));
  const viewed = navigation.viewer();

  expect({ collapsed, opened, viewed }).toEqual({
    collapsed: { count: "画像 1 件", strip: null, notice: null },
    opened: {
      blocks: [
        "● Edit(src/order/reserve.ts)",
        "  ▸ 結果を表示 (画像 1 件)",
        "src/order/reserve.ts1 -old1 +new",
        "許可しました",
      ],
      strip: [{ src: "/api/conversations/c1/images/a", number: "1" }],
      notice: "画像 1 件は保存できなかったため表示できません",
      noticeAfterStrip: true,
    },
    viewed: {
      images: [{ url: "/api/conversations/c1/images/a", alt: "画像 1 / 1" }],
      index: 0,
    },
  });
});

it("保存できた画像が無く保存できなかった画像だけがあるまとまりは、行に画像の枚数を出さず、開くと実行と結果の行の後に案内だけを出す", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "撮って"),
    toolUse(2, "npx playwright screenshot"),
    toolResult(3, [], 2),
  ]);

  await open(fixture);

  const row = screen.getByRole("button", { name: /^● Bash/ });
  const collapsed = {
    spans: [...row.children].map((child) => child.textContent),
    strip: stripOf(row.nextElementSibling),
    notice: screen.queryByText("画像 2 件は保存できなかったため表示できません"),
  };

  fireEvent.click(row);

  const body = row.parentElement!.children[1]!;
  const tail = body.lastElementChild!;
  const opened = {
    blocks: [...body.children].slice(0, -1).map((child) => child.textContent),
    strip: tail.querySelector('[aria-label="画像の並び"]'),
    notice: tail.querySelector("p")?.textContent ?? null,
    indent: ["pl-[2ch]", "font-mono", "text-xs"].map((name) => tail.classList.contains(name)),
  };

  expect({ collapsed, opened }).toEqual({
    collapsed: {
      spans: ["● Bash(npx playwright screenshot)"],
      strip: null,
      notice: null,
    },
    opened: {
      blocks: [
        "● Bash(npx playwright screenshot)",
        "  ⎿  (出力なし)  画像 2 件は保存できなかったため表示できません",
      ],
      strip: null,
      notice: "画像 2 件は保存できなかったため表示できません",
      indent: [true, true, true],
    },
  });
});

it("スマホの会話で、まとまりを開くと、ツールの実行の行・結果の要約・差分・許可の答えが記録の順に並ぶ", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    toolResult(3, []),
    diffEvent(4, "src/order/reserve.ts", ["-old", "+new"]),
    {
      type: "permission_decision",
      payload: { request_id: "r1", behavior: "allow" },
      seq: 5,
      createdAt: 5000,
    } as Event,
  ]);
  await open(fixture);
  const row = screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" });
  fireEvent.click(row);

  expect(row.parentElement?.textContent).toBe(
    "● Edit(src/order/reserve.ts)● Edit(src/order/reserve.ts)  ⎿  (出力なし)src/order/reserve.ts1 -old1 +new許可しました",
  );
});

it("（US-081）スマホの会話で、ツールの実行のまとまりの行をタップすると差分が出て、もう一度押すと閉じる", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", ["-const old = 1;", "+const next = 1;"]),
  ]);
  await open(fixture);
  const row = screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" });
  const closed = {
    expanded: row.getAttribute("aria-expanded"),
    heading: screen.queryByText("src/order/reserve.ts", { exact: true }),
  };
  fireEvent.click(row);
  const opened = {
    expanded: row.getAttribute("aria-expanded"),
    heading: screen.getByText("src/order/reserve.ts", { exact: true }).textContent,
    lines: diffLines(),
  };
  fireEvent.click(row);
  const reclosed = {
    expanded: row.getAttribute("aria-expanded"),
    heading: screen.queryByText("src/order/reserve.ts", { exact: true }),
  };

  expect({ closed, opened, reclosed }).toEqual({
    closed: { expanded: "false", heading: null },
    opened: {
      expanded: "true",
      heading: "src/order/reserve.ts",
      lines: ["-const old = 1;", "+const next = 1;"],
    },
    reclosed: { expanded: "false", heading: null },
  });
});

it("（US-081）スマホの会話で、ツールの実行が無く差分だけのまとまりは「● 差分 <ファイルのパス>」の行になり、タップすると差分が出る", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    diffEvent(2, "src/order/reserve.ts", ["-old", "+new"]),
  ]);
  await open(fixture);
  const row = screen.getByRole("button", { name: "● 差分 src/order/reserve.ts" });
  const before = row.getAttribute("aria-expanded");
  fireEvent.click(row);

  expect({
    before,
    after: row.getAttribute("aria-expanded"),
    heading: screen.getByText("src/order/reserve.ts", { exact: true }).textContent,
    lines: diffLines(),
  }).toEqual({
    before: "false",
    after: "true",
    heading: "src/order/reserve.ts",
    lines: ["-old", "+new"],
  });
});

it("（US-081）スマホの会話で、25 行を超える差分は、まとまりを開くと先頭 10 行と「残り n 行」が出て、押すと残りの行が全部出る", async () => {
  const lines = numberedDiffLines(30);
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", lines),
  ]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" }));
  const shown = () => diffLines();
  const folded = {
    lines: shown(),
    more: screen.getByRole("button", { name: "残り 20 行" }).textContent,
    fold: screen.queryByRole("button", { name: "畳む" }),
  };
  fireEvent.click(screen.getByRole("button", { name: "残り 20 行" }));
  const opened = {
    lines: shown(),
    more: screen.queryByRole("button", { name: "残り 20 行" }),
    fold: screen.getByRole("button", { name: "畳む" }).textContent,
  };

  expect({ folded, opened }).toEqual({
    folded: {
      lines: lines.slice(0, 10),
      more: "残り 20 行",
      fold: null,
    },
    opened: {
      lines,
      more: null,
      fold: "畳む",
    },
  });
});

it("（US-081）スマホの会話で、開いた長い差分の末尾の「畳む」を押すと、先頭 10 行と「残り n 行」に戻る", async () => {
  const lines = numberedDiffLines(30);
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", lines),
  ]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" }));
  fireEvent.click(screen.getByRole("button", { name: "残り 20 行" }));
  const before = diffLines().length;
  fireEvent.click(screen.getByRole("button", { name: "畳む" }));

  expect({
    before,
    lines: diffLines(),
    more: screen.getByRole("button", { name: "残り 20 行" }).textContent,
    fold: screen.queryByRole("button", { name: "畳む" }),
  }).toEqual({
    before: 30,
    lines: lines.slice(0, 10),
    more: "残り 20 行",
    fold: null,
  });
});

it("（US-081）スマホの会話で、まとまりを閉じて開き直しても、開いていた差分は開いたまま出る", async () => {
  const lines = numberedDiffLines(30);
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", lines),
  ]);
  await open(fixture);
  const row = screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" });
  fireEvent.click(row);
  fireEvent.click(screen.getByRole("button", { name: "残り 20 行" }));
  fireEvent.click(row);
  const closed = diffLines().length;
  fireEvent.click(row);

  expect({
    closed,
    lines: diffLines().length,
    fold: screen.getByRole("button", { name: "畳む" }).textContent,
    more: screen.queryByRole("button", { name: "残り 20 行" }),
  }).toEqual({ closed: 0, lines: 30, fold: "畳む", more: null });
});

it("（US-081）スマホの会話の差分でも、削除した行と追加した行が続くかたまりでは、行の中で変わった語や記号だけが濃い地の色で示される", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", [
      "-在庫は出荷時に減らす。",
      "+在庫は予約の作成時に引き当て、出荷時に減らす。",
    ]),
  ]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" }));
  const strong = (selector: string) =>
    [...document.querySelectorAll(selector)].map((element) => ({
      text: element.textContent,
      col: element.getAttribute("data-col"),
    }));
  const number = document.querySelector(".bg-add [data-col-end]");

  expect({
    del: strong(".bg-del-strong"),
    add: strong(".bg-add-strong"),
    lines: diffLines(),
    number: {
      col: number?.getAttribute("data-col"),
      end: number?.getAttribute("data-col-end"),
    },
  }).toEqual({
    del: [],
    add: [{ text: "予約の作成時に引き当て、", col: "6" }],
    lines: ["-在庫は出荷時に減らす。", "+在庫は予約の作成時に引き当て、出荷時に減らす。"],
    number: { col: "0", end: "2" },
  });
});

it("（US-081）スマホの会話の差分で、濃い地の色が付いた行を選んで引用すると、変わった部分の前後を含む元の桁と文字がそのまま引用される", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", [
      "-在庫は出荷時に減らす。",
      "+在庫は予約の作成時に引き当て、出荷時に減らす。",
    ]),
  ]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" }));
  selectBetween(["+在庫は", 2], ["出荷時に減らす。", 2]);
  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "何を変えた?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });

  expect(fixture.stockApi.add.mock.calls).toEqual([
    [
      "c1",
      {
        kind: "question",
        text: "何を変えた?",
        quote: {
          kind: "conversation",
          mode: "char",
          text: "庫は予約の作成時に引き当て、出荷",
          start: { seq: 3, line: 1, col: 4 },
          end: { seq: 3, line: 1, col: 20 },
        },
      },
    ],
  ]);
});

it("スマホの会話で、まとまりを開いて出た差分の行を選ぶと、PC と同じ行と桁で引用をストックできる", async () => {
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", ["-old", "+new"]),
  ]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" }));
  selectText("old", 0, 3);
  fireEvent.click(await screen.findByRole("button", { name: "質問" }));
  fireEvent.change(screen.getByRole("textbox", { name: "質問" }), {
    target: { value: "何を変えた?" },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ストックする" }));
  });

  expect(fixture.stockApi.add.mock.calls).toEqual([
    [
      "c1",
      {
        kind: "question",
        text: "何を変えた?",
        quote: {
          kind: "conversation",
          mode: "char",
          text: "old",
          start: { seq: 3, line: 0, col: 3 },
          end: { seq: 3, line: 0, col: 6 },
        },
      },
    ],
  ]);
});

it("スマホで差分の引用へ移ると、まとまりだけを開いて差分は先頭 10 行のまま出し、差分の先頭に移る", async () => {
  const lines = numberedDiffLines(30);
  const fixture = conversationFixture(snapshot({ lastSeq: 3, lastReadSeq: 3 }), [
    userMessage(1, "直して"),
    editUse(2, "src/order/reserve.ts"),
    diffEvent(3, "src/order/reserve.ts", lines),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1?seq=3&quote=1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          focusSeq={3}
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });
  await screen.findByRole("textbox", { name: "返事" });
  const row = screen.getByRole("button", { name: "● Edit(src/order/reserve.ts)" });
  const arrived = document.querySelector(".quote-arrival");

  expect({
    expanded: row.getAttribute("aria-expanded"),
    lines: diffLines().length,
    more: screen.getByRole("button", { name: "残り 20 行" }).textContent,
    arrived: arrived?.textContent?.startsWith("src/order/reserve.ts"),
    scrolled: scrolled.map((element) => element === arrived),
  }).toEqual({
    expanded: "true",
    lines: 10,
    more: "残り 20 行",
    arrived: true,
    scrolled: [true],
  });
});

it("（US-081）AI の発言の Markdown の画像は、「[画像: <代わりの文>]」の行のすぐ下に、番号を付けずに並べ、相対パスは会話の作業ディレクトリから読む", async () => {
  const fixture = conversationFixture(snapshot(), [
    assistantText(1, "予約の画面です\n![予約の画面](docs/shot.png)\n以上です"),
  ]);

  await open(fixture);

  const line = screen.getByText("[画像: 予約の画面]").parentElement!;
  expect({
    line: line.textContent,
    strip: stripOf(line.nextElementSibling),
    after: line.nextElementSibling?.nextElementSibling?.textContent,
  }).toEqual({
    line: "[画像: 予約の画面] ",
    strip: [{ src: "/api/conversations/c1/files/image?path=docs%2Fshot.png", number: null }],
    after: "以上です",
  });
});

it("（US-081）スマホの会話で、開発者の発言のコードの囲み・箇条書き・強調が、吹き出しの中で AI の発言と同じ見た目で出て、コードを含む吹き出しだけを最大の幅に広げる", async () => {
  const text = "出力は次のとおり。\n```\n$ vp i\n```\n**残りの手順**は次の 2 つ。\n- テストを流す";
  const fixture = conversationFixture(snapshot(), [
    userMessage(1, text),
    assistantText(2, text),
    userMessage(3, "**了解**"),
  ]);

  await open(fixture);

  const bubble = (seq: number) => {
    const children = [...document.getElementById(`event-${seq}`)!.children];
    return children.find(
      (child) => child.classList.contains("bg-raised") || child.classList.contains("relative"),
    )!;
  };
  const content = (seq: number) => (seq === 2 ? bubble(2).children[1] : bubble(seq).children[0]);
  const shown = (root: Element) =>
    [...root.children].map((line) => ({
      className: line.className.replace("bg-ground", "bg-raised"),
      html: line.innerHTML,
    }));
  expect({
    you: shown(content(1)),
    code: [
      content(1).querySelector(".font-mono")?.className.includes("bg-ground"),
      content(2).querySelector(".font-mono")?.className.includes("bg-raised"),
    ],
    wide: [bubble(1), bubble(3)].map((element) => element.classList.contains("w-[85%]")),
  }).toEqual({
    you: shown(content(2)),
    code: [true, true],
    wide: [true, false],
  });
  expect(bubble(1).textContent).toBe(
    "出力は次のとおり。$ vp i残りの手順は次の 2 つ。• テストを流す",
  );
});

function withDraft(text: string, images: string[]): Snapshot {
  return {
    ...snapshot(),
    draft: { text, images, updatedAt: 1, updatedBy: "pc" },
  };
}

const thumbnails = () =>
  [...(screen.queryByRole("list", { name: "添えた画像" })?.querySelectorAll("li") ?? [])].map(
    (item) =>
      item.querySelector("img")?.getAttribute("src") ??
      item.querySelector("[data-thumbnail-state]")?.textContent ??
      null,
  );

it("（US-081）入力欄に添えた画像は入力欄の上に番号付きの縮小で並び、縮小の「×」で外すと、残りの番号を振り直して、その画像を除いた書きかけをすぐに保存する", async () => {
  const fixture = conversationFixture(withDraft("見て", ["a", "b"]), [userMessage(1, "始めて")]);
  await open(fixture);
  const numbers = () =>
    [
      ...screen.getByRole("list", { name: "添えた画像" }).querySelectorAll("[data-image-number]"),
    ].map((number) => number.textContent);
  const before = { thumbnails: thumbnails(), numbers: numbers() };

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "画像 1 を外す" }));
  });

  expect({
    before,
    after: { thumbnails: thumbnails(), numbers: numbers() },
    saved: fixture.api.saveDraft.mock.calls.map(([, body]) => [body.text, body.images]),
  }).toEqual({
    before: {
      thumbnails: ["/api/conversations/c1/images/a", "/api/conversations/c1/images/b"],
      numbers: ["1", "2"],
    },
    after: { thumbnails: ["/api/conversations/c1/images/b"], numbers: ["1"] },
    saved: [["見て", ["b"]]],
  });
});

it("入力欄の縮小を押すと、入力欄の画像を縮小の番号の順に画像のビューアに出し、押した画像から始める", async () => {
  const fixture = conversationFixture(withDraft("", ["a", "b"]), [userMessage(1, "始めて")]);
  const navigation = createMemoryNavigation("/conversations/c1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });

  fireEvent.click(await screen.findByRole("button", { name: "添えた画像 2" }));

  expect(navigation.viewer()).toEqual({
    images: [
      { url: "/api/conversations/c1/images/a", alt: "画像 1 / 2" },
      { url: "/api/conversations/c1/images/b", alt: "画像 2 / 2" },
    ],
    index: 1,
  });
});

async function openTracked(fixture: ReturnType<typeof conversationFixture>) {
  const navigation = createMemoryNavigation("/conversations/c1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });
  await screen.findByRole("textbox", { name: "返事" });
  return navigation;
}

it("送った発言の画像を押すと、その発言の画像を画像のビューアに出し、押した画像から始める", async () => {
  const fixture = conversationFixture(snapshot(), [sentImages(1, "見て", ["A", "B"])]);
  const navigation = await openTracked(fixture);

  fireEvent.click(screen.getByRole("button", { name: "画像 2 / 2" }));

  expect(navigation.viewer()).toEqual({
    images: [
      { url: "/api/conversations/c1/images/A", alt: "画像 1 / 2" },
      { url: "/api/conversations/c1/images/B", alt: "画像 2 / 2" },
    ],
    index: 1,
  });
});

it("AI の発言の Markdown の画像を押すと、画像のビューアに出す", async () => {
  const fixture = conversationFixture(snapshot(), [
    assistantText(1, "予約の画面です\n![予約の画面](docs/shot.png)"),
  ]);
  const navigation = await openTracked(fixture);

  fireEvent.click(screen.getByRole("button", { name: "予約の画面" }));

  expect(navigation.viewer()).toEqual({
    images: [
      {
        url: "/api/conversations/c1/files/image?path=docs%2Fshot.png",
        alt: "予約の画面",
        description: "予約の画面",
      },
    ],
    index: 0,
  });
});

it("AI が書いている途中の文の Markdown の画像を押すと、画像のビューアに出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "撮って")]);
  const navigation = await openTracked(fixture);
  act(() =>
    fixture.stores.get("c1")!.receive({
      topic: "conversation:c1",
      seq: 0,
      type: "delta",
      payload: { text: "撮りました\n![撮った画面](docs/shot.png)" },
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "撮った画面" }));

  expect(navigation.viewer()).toEqual({
    images: [
      {
        url: "/api/conversations/c1/files/image?path=docs%2Fshot.png",
        alt: "撮った画面",
        description: "撮った画面",
      },
    ],
    index: 0,
  });
});

it("選んだ画像を上げ終えるまでは縮小の並びの末尾に「読み込み中」の枠を出し、上げ終えると縮小に替わり、上げられなかった画像の枠は消えてメッセージに理由を出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  const pending = new Map<string, { done: () => void; fail: () => void }>();
  fixture.api.upload.mockImplementation(
    (_id, file) =>
      new Promise((resolve, reject) => {
        pending.set(file.name, {
          done: () => resolve({ image: { id: file.name.replace(".png", "") } }),
          fail: () => reject(new Error("画像が大きすぎます")),
        });
      }),
  );
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像"), {
      target: {
        files: [
          new File(["x"], "a.png", { type: "image/png" }),
          new File(["y"], "b.png", { type: "image/png" }),
        ],
      },
    });
  });
  const uploading = thumbnails();
  await act(async () => pending.get("a.png")!.done());
  const half = thumbnails();

  await act(async () => pending.get("b.png")!.fail());

  expect({
    uploading,
    half,
    done: thumbnails(),
    message: screen.getByRole("alert").textContent,
  }).toEqual({
    uploading: ["読み込み中", "読み込み中"],
    half: ["/api/conversations/c1/images/a", "読み込み中"],
    done: ["/api/conversations/c1/images/a"],
    message: "画像が大きすぎます",
  });
});

it("縮小を読み込めない画像は「見つかりません」の枠を出し、「×」で外せる", async () => {
  const fixture = conversationFixture(withDraft("", ["gone"]), [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.error(screen.getByRole("list", { name: "添えた画像" }).querySelector("img")!);
  const missing = thumbnails();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "画像 1 を外す" }));
  });

  expect({ missing, removed: thumbnails() }).toEqual({ missing: ["見つかりません"], removed: [] });
});

it("送った返事の「取り消す」を押してから取り消しの応答が届くまでは、縮小の「×」を押せない", async () => {
  const data = withDraft("直して", ["a"]);
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  let respond = () => {};
  fixture.api.retract.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        respond = () => resolve({ draft: structuredClone(data.draft) });
      }),
  );
  fixture.api.send.mockImplementationOnce(async () => ({
    result: "delivered",
    queueItem: null,
  }));
  await open(fixture);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
    receiveDeliveredReply(fixture);
  });

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "取り消す" }));
  });
  const waiting = (screen.getByRole("button", { name: "画像 1 を外す" }) as HTMLButtonElement)
    .disabled;
  await act(async () => respond());

  expect({
    waiting,
    after: (screen.getByRole("button", { name: "画像 1 を外す" }) as HTMLButtonElement).disabled,
  }).toEqual({ waiting: true, after: false });
});

it("送れなかった画像だけの返事の画像を「×」で外して入力欄を空にすると、「未送信」が消える", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像"), {
      target: { files: [new File(["x"], "a.png", { type: "image/png" })] },
    });
  });
  act(() => fixture.setConnected(false));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  const failed = screen.queryByText(/^未送信/)?.textContent ?? null;
  act(() => fixture.setConnected(true));

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "画像 1 を外す" }));
  });

  expect({ failed, after: screen.queryByText(/^未送信/)?.textContent ?? null }).toEqual({
    failed: "未送信: サーバーにつながりません",
    after: null,
  });
});

it("「読み込み中」の枠があるときに「送る」を押すと、上げ終えた画像だけを送り、上げている途中の画像は送る応答を待つあいだに上げ終えると、送った文と画像を除いて縮小で入力欄に残る", async () => {
  const data = withDraft("見て", ["a"]);
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  let uploaded = () => {};
  fixture.api.upload.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        uploaded = () => resolve({ image: { id: "b" } });
      }),
  );
  let delivered = () => {};
  fixture.api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        delivered = () => {
          data.draft = null;
          resolve({ result: "delivered", queueItem: null });
        };
      }),
  );
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "足す" }));
  await act(async () => {
    fireEvent.change(screen.getByLabelText("画像"), {
      target: { files: [new File(["x"], "b.png", { type: "image/png" })] },
    });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });

  await act(async () => uploaded());
  await act(async () => delivered());

  expect({
    sent: fixture.api.send.mock.calls.map(([, body]) => [body.text, body.images]),
    reply: replyBox().value,
    thumbnails: thumbnails(),
  }).toEqual({
    sent: [["見て", ["a"]]],
    reply: "",
    thumbnails: ["/api/conversations/c1/images/b"],
  });
});

it("改名前に送り先が変わって未送信のまま残った返事を開くと、保存済みの画像を上書きせず、現在の案内を出す", async () => {
  const data = withDraft("画像を見て", ["a", "b"]);
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  fixture.services.unsent.keepText(
    "c1",
    {
      text: "画像を見て",
      reason: "旧名称が変更されました。送り先を確認して、もう一度送ってください。",
      images: false,
    },
    data.draft!.updatedAt,
  );

  await open(fixture);

  expect({
    images: thumbnails(),
    saved: fixture.api.saveDraft.mock.calls,
    notice: screen.getByRole("alert").textContent,
  }).toEqual({
    images: ["/api/conversations/c1/images/a", "/api/conversations/c1/images/b"],
    saved: [],
    notice: "未送信: AI の設定が変更されました。送り先を確認して、もう一度送ってください。",
  });
});

it("古いエージェントへの送信を断られて開き直しても、保存した添付を送り直せる", async () => {
  const data = withDraft("画像を見て", ["a", "b"]);
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  fixture.api.send.mockImplementationOnce(async () => {
    data.conversation = { ...data.conversation, agent: "codex", agentRevision: 2 };
    throw new ConversationApiError(
      409,
      "conflict",
      "AI の設定が変更されました。送り先を確認して、もう一度送ってください。",
    );
  });
  await open(fixture);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
  cleanup();
  fixture.forgetStores();
  await open(fixture);
  expect(screen.getByRole("alert").textContent).toContain("AI の設定が変更されました");
  expect(thumbnails()).toEqual([
    "/api/conversations/c1/images/a",
    "/api/conversations/c1/images/b",
  ]);
  await act(async () => fireEvent.change(replyBox(), { target: { value: "画像を確認して" } }));
  await act(async () => fixture.clock.advance(1000));
  expect(fixture.api.saveDraft.mock.lastCall?.[1].images).toEqual(["a", "b"]);
});

function switchOnNextSend(fixture: ReturnType<typeof conversationFixture>, data: Snapshot) {
  fixture.api.send.mockImplementationOnce(async () => {
    data.conversation = { ...data.conversation, agent: "codex", agentRevision: 2 };
    throw new ConversationApiError(
      409,
      "conflict",
      "AI の設定が変更されました。送り先を確認して、もう一度送ってください。",
    );
  });
}

it.each(["先発だけ成功", "後発だけ成功"] as const)(
  "競合後の下書き保存が逆順に届いても最後の編集を開き直せる（%s）",
  async (outcome) => {
    const data = withDraft("変更前", ["a"]);
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    switchOnNextSend(fixture, data);
    let finishOldSave!: () => void;
    fixture.api.saveDraft.mockImplementationOnce(async (_id, body) => {
      const saved = {
        text: body.text,
        images: body.images,
        updatedAt: body.editedAt,
        updatedBy: body.clientId,
      };
      if (outcome === "先発だけ成功") data.draft = saved;
      return new Promise((resolve, reject) => {
        finishOldSave = () =>
          outcome === "先発だけ成功"
            ? resolve({ draft: saved, applied: true })
            : reject(new TypeError("Failed to fetch"));
      });
    });
    if (outcome === "先発だけ成功")
      fixture.api.saveDraft.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await open(fixture);
    await act(async () => fireEvent.change(replyBox(), { target: { value: "競合時の編集" } }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
    await act(async () => fireEvent.change(replyBox(), { target: { value: "競合の後に追記" } }));
    await act(async () => fixture.clock.advance(500));
    const backup = fixture.services.unsent.get("c1");
    expect(backup?.text).toBe("競合の後に追記");
    expect(backup?.images).toBe(outcome === "先発だけ成功");
    await act(async () => finishOldSave());
    expect(fixture.services.unsent.get("c1")).toEqual(backup);

    cleanup();
    fixture.forgetStores();
    await open(fixture);
    expect(replyBox().value).toBe("競合の後に追記");
    expect(thumbnails()).toEqual(
      outcome === "後発だけ成功" ? ["/api/conversations/c1/images/a"] : [],
    );
  },
);

it.each(["入力を消去", "新しい送り先に送信"] as const)(
  "%sして空になった入力欄に、遅れた下書きの保存失敗で古い文が戻らない",
  async (action) => {
    const data = withDraft("変更前", []);
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    switchOnNextSend(fixture, data);
    let failSave!: (error: Error) => void;
    fixture.api.saveDraft.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failSave = reject;
        }),
    );
    await open(fixture);
    await act(async () => fireEvent.change(replyBox(), { target: { value: "古い書きかけ" } }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
    expect(fixture.services.unsent.get("c1")?.text).toBe("古い書きかけ");
    if (action === "入力を消去") {
      await act(async () => fireEvent.change(replyBox(), { target: { value: "" } }));
      await act(async () => fixture.clock.advance(500));
    } else {
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
    }
    expect(fixture.services.unsent.get("c1")).toBeNull();
    await act(async () => failSave(new TypeError("Failed to fetch")));
    cleanup();
    fixture.forgetStores();
    await open(fixture);
    expect(replyBox().value).toBe("");
    expect(fixture.services.unsent.get("c1")).toBeNull();
  },
);

it.each(["確定", "未確定", "別端末が保存"] as const)(
  "エージェント変更後に下書き保存の応答が途切れて開き直すと、保存が%sの添付を識別する",
  async (outcome) => {
    const data = withDraft("変更前", ["a", "b"]);
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    fixture.api.send.mockImplementationOnce(async () => {
      data.conversation = { ...data.conversation, agent: "codex", agentRevision: 2 };
      throw new ConversationApiError(
        409,
        "conflict",
        "AI の設定が変更されました。送り先を確認して、もう一度送ってください。",
      );
    });
    let rejectSave!: (error: Error) => void;
    fixture.api.saveDraft.mockImplementationOnce(async (_id, body) => {
      if (outcome === "確定") {
        data.draft = {
          text: body.text,
          images: body.images,
          updatedAt: body.editedAt,
          updatedBy: body.clientId,
        };
      }
      return new Promise((_resolve, reject) => {
        rejectSave = reject;
      });
    });
    await open(fixture);
    await act(async () => fireEvent.change(replyBox(), { target: { value: "添付を確認して" } }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
    const save = fixture.api.saveDraft.mock.lastCall?.[1];
    expect(save?.images).toEqual(["a", "b"]);
    await act(async () => fixture.clock.advance(100));
    if (outcome === "別端末が保存") {
      data.draft = {
        text: "別の端末の編集",
        images: ["c"],
        updatedAt: save!.editedAt + 1,
        updatedBy: "another-device",
      };
    }
    await act(async () => rejectSave(new TypeError("Failed to fetch")));
    cleanup();
    fixture.forgetStores();
    await open(fixture);
    expect({ text: replyBox().value, images: thumbnails() }).toEqual(
      outcome === "別端末が保存"
        ? { text: "別の端末の編集", images: ["/api/conversations/c1/images/c"] }
        : {
            text: "添付を確認して",
            images:
              outcome === "確定"
                ? ["/api/conversations/c1/images/a", "/api/conversations/c1/images/b"]
                : [],
          },
    );
    if (outcome !== "別端末が保存")
      expect(screen.getByRole("alert").textContent).toContain("AI の設定が変更されました");
  },
);

it.each(["初回履歴", "再接続の再送", "ライブ通知"] as const)(
  "%sで切り替えの記録だけを受け取っても、送り先を更新して入力中の文を保つ",
  async (source) => {
    const data = withDraft("保存した書きかけ", []);
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    const boundary = {
      type: "agent_changed",
      seq: 2,
      createdAt: 2,
      payload: { from: "claude", to: "codex" },
    } as const;
    const switchAgent = () => {
      data.conversation = {
        ...data.conversation,
        agent: "codex",
        agentRevision: 2,
        lastSeq: 2,
      };
    };
    if (source === "初回履歴") {
      fixture.api.events.mockImplementationOnce(async () => {
        switchAgent();
        return { events: [userMessage(1, "始めて"), boundary], lastSeq: 2, hasMore: false };
      });
    }
    await open(fixture);
    if (source !== "初回履歴") {
      await act(async () => fireEvent.change(replyBox(), { target: { value: "入力中の文" } }));
      const store = fixture.stores.get("c1")!;
      switchAgent();
      await act(async () =>
        store.receive({
          topic: "conversation:c1",
          type: "event",
          seq: boundary.seq,
          payload: { ...boundary, conversation_id: "c1", created_at: 2, sdk_uuid: null },
        }),
      );
    }
    expect(screen.getByText("エージェントを Codex に切り替えました")).toBeVisible();
    expect(screen.getByText("Codex", { exact: true })).toBeVisible();
    expect(replyBox().value).toBe(source === "初回履歴" ? "保存した書きかけ" : "入力中の文");
  },
);

it("古い会話の取得が切り替え後に届いても送り先と入力中の文を保つ", async () => {
  const data = snapshot();
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  await open(fixture);
  const store = fixture.stores.get("c1")!;
  let returnOld!: () => void;
  const old = structuredClone(data);
  fixture.api.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        returnOld = () => resolve(old);
      }),
  );
  const earlier = store.refresh();
  await act(async () => fireEvent.change(replyBox(), { target: { value: "入力中の文" } }));
  data.conversation = { ...data.conversation, agent: "codex", agentRevision: 2, lastSeq: 2 };
  await act(async () =>
    store.receive({
      topic: "conversation:c1",
      type: "event",
      seq: 2,
      payload: {
        type: "agent_changed",
        payload: { from: "claude", to: "codex" },
        seq: 2,
        created_at: 2,
        conversation_id: "c1",
        sdk_uuid: null,
      },
    }),
  );
  expect(screen.getByText("Codex", { exact: true })).toBeVisible();
  await act(async () => {
    returnOld();
    await earlier;
  });
  expect(screen.getByText("Codex", { exact: true })).toBeVisible();
  expect(replyBox().value).toBe("入力中の文");
});

it.each(["旧受付の手動再送", "旧受付のHTTPだけが遅着", "切り替え後の初受付"] as const)(
  "受付記録と切り替えの順でスマホの取り消しを決める: %s",
  async (scenario) => {
    const data = snapshot();
    data.conversation.agentRevision = 0;
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    await open(fixture);
    const store = fixture.stores.get("c1")!;
    const send = () => fireEvent.click(screen.getByRole("button", { name: "送る" }));
    const bar = () => screen.queryByRole("status", { name: "取り消しの帯" });
    const record = (seq: number, id: string) =>
      store.receiveEvent({
        type: "user_message",
        seq,
        createdAt: fixture.clock.now(),
        payload: {
          text: "確認して",
          origin: "developer",
          images: [],
          client_ids: [id],
          retract: {
            sdk_uuid: "sent",
            resume_at: null,
            first: true,
            before: { run_state: "idle", stop_reason: null, resets_at: null },
          },
        },
      });
    fixture.api.send.mockImplementationOnce(async (_id, body) => {
      if (scenario === "切り替え後の初受付") throw new TypeError("Failed to fetch");
      record(2, body.clientMessageId);
      if (scenario === "旧受付の手動再送") throw new TypeError("Failed to fetch");
      await pending;
      return { result: "delivered", queueItem: null, deliveredSeq: 2 };
    });
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    await act(async () => {
      fireEvent.change(replyBox(), { target: { value: "確認して" } });
      send();
    });
    const revision = scenario === "切り替え後の初受付" ? 2 : 4;
    await act(async () => {
      data.conversation = {
        ...data.conversation,
        agent: "codex",
        agentRevision: revision,
        lastSeq: revision,
      };
      if (revision === 4) store.receiveEvent(assistantText(3, "確認しました"));
      store.receiveEvent({
        type: "agent_changed",
        seq: revision,
        createdAt: fixture.clock.now(),
        payload: { from: "claude", to: "codex" },
      });
      await store.refresh();
    });
    expect(bar()).toBeNull();
    expect(screen.getByText("Codex", { exact: true })).toBeVisible();
    if (scenario === "旧受付のHTTPだけが遅着") await act(async () => complete());
    else {
      fixture.api.send.mockResolvedValueOnce({
        result: "delivered",
        queueItem: null,
        deliveredSeq: scenario === "切り替え後の初受付" ? 3 : 2,
        retractable: true,
      });
      await act(async () => send());
      const [first, again] = fixture.api.send.mock.calls.map(([, body]) => body);
      expect([first.expectedAgentRevision, again.expectedAgentRevision]).toEqual([0, revision]);
      expect(again.clientMessageId).toBe(first.clientMessageId);
      if (scenario === "切り替え後の初受付") {
        expect(within(bar()!).getByRole("button", { name: "取り消す" })).toBeEnabled();
        await act(async () => record(3, again.clientMessageId));
      }
    }
    if (scenario === "切り替え後の初受付") {
      expect(bar()).toHaveTextContent("送りました");
      await act(async () =>
        fireEvent.click(within(bar()!).getByRole("button", { name: "取り消す" })),
      );
      expect(fixture.api.retract).toHaveBeenCalledExactlyOnceWith(
        "c1",
        fixture.api.send.mock.lastCall![1].clientMessageId,
        3,
      );
    } else {
      const current = bar();
      if (current) {
        fixture.api.retract.mockRejectedValueOnce(
          new ConversationApiError(409, "conflict", "変更前の発言です"),
        );
        await act(async () =>
          fireEvent.click(within(current).getByRole("button", { name: "取り消す" })),
        );
      }
      expect({
        bar: current?.firstChild?.textContent,
        retracts: fixture.api.retract.mock.calls,
      }).toEqual({
        bar: undefined,
        retracts: [],
      });
    }
  },
);

it.each(["AIの応答", "エージェントの切り替え"] as const)(
  "%sが返事の記録より先に届くと、スマホの取り消しを確定しない",
  async (barrier) => {
    const data = snapshot();
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    let finish!: () => void;
    fixture.api.send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ result: "delivered", queueItem: null, deliveredSeq: 2 });
        }),
    );
    await open(fixture);
    const store = fixture.stores.get("c1")!;
    const bar = () => screen.queryByRole("status", { name: "取り消しの帯" });
    await act(async () => {
      fireEvent.change(replyBox(), { target: { value: "確認して" } });
      fireEvent.click(screen.getByRole("button", { name: "送る" }));
    });
    expect(within(bar()!).getByRole("button", { name: "取り消す" })).toBeDisabled();

    await act(async () => {
      if (barrier === "AIの応答") store.receiveEvent(assistantText(3, "見ます"));
      else {
        data.conversation = { ...data.conversation, agent: "codex", agentRevision: 3 };
        store.receiveEvent({
          type: "agent_changed",
          seq: 3,
          createdAt: fixture.clock.now(),
          payload: { from: "claude", to: "codex" },
        });
      }
      finish();
    });
    expect(bar()).toBeNull();

    await act(async () => receiveDeliveredReply(fixture));
    expect(bar()).toBeNull();
    expect(fixture.api.retract).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "通常の返事はHTTPの受付後すぐ取り消せる（受付番号あり %s）",
  async (header) => {
    const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
    fixture.api.send.mockResolvedValueOnce({
      result: "delivered",
      queueItem: null,
      ...(header ? { deliveredSeq: 2, retractable: true } : {}),
    });
    await open(fixture);
    await act(async () => {
      fireEvent.change(replyBox(), { target: { value: "確認して" } });
      fireEvent.click(screen.getByRole("button", { name: "送る" }));
    });
    const button = screen.getByRole("button", { name: "取り消す" });
    const disabledOnReceipt = button.hasAttribute("disabled");
    await act(async () => fireEvent.click(button));
    expect({ disabledOnReceipt, retracts: fixture.api.retract.mock.calls }).toEqual({
      disabledOnReceipt: false,
      retracts: [
        header
          ? ["c1", fixture.api.send.mock.lastCall![1].clientMessageId, 2]
          : ["c1", fixture.api.send.mock.lastCall![1].clientMessageId],
      ],
    });
  },
);

it.each([
  { eventFirst: true, oldFirst: true },
  { eventFirst: false, oldFirst: true },
  { eventFirst: false, oldFirst: false },
])(
  "10分を過ぎた再送では新しい受付を取り消せる（新しい記録がHTTPより先 $eventFirst、旧履歴が先着 $oldFirst）",
  async ({ eventFirst, oldFirst }) => {
    const data = snapshot({ agentRevision: 0 });
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    const serverOffset = oldFirst ? 6_000 : -6_000;
    const oldAcceptedAt = fixture.clock.now() + serverOffset;
    const record = (seq: number, id: string): Event => ({
      type: "user_message",
      seq,
      createdAt: seq === 2 ? oldAcceptedAt : fixture.clock.now() + serverOffset,
      payload: {
        origin: "developer",
        text: "確認して",
        images: [],
        client_ids: [id],
        retract: {
          sdk_uuid: "turn-" + seq,
          resume_at: null,
          first: true,
          before: { run_state: "idle", stop_reason: null, resets_at: null },
        },
      },
    });
    await open(fixture);
    const store = fixture.stores.get("c1")!;
    const send = () => fireEvent.click(screen.getByRole("button", { name: "送る" }));
    fixture.api.send.mockImplementationOnce(async (_id, input) => {
      if (oldFirst) store.receiveEvent(record(2, input.clientMessageId));
      throw new TypeError("Failed to fetch");
    });
    await act(async () => {
      fireEvent.change(replyBox(), { target: { value: "確認して" } });
      send();
    });
    await act(async () => {
      fixture.clock.advance(600001);
      data.conversation = {
        ...data.conversation,
        agent: "codex",
        agentRevision: 4,
        lastSeq: 4,
      };
      store.receiveEvent(assistantText(3, "見ます"));
      store.receiveEvent({
        type: "agent_changed",
        seq: 4,
        createdAt: fixture.clock.now(),
        payload: { from: "claude", to: "codex" },
      });
      await store.refresh();
    });
    fixture.api.send.mockImplementationOnce(async (_id, input) => {
      await Promise.resolve();
      if (eventFirst) store.receiveEvent(record(5, input.clientMessageId));
      return {
        result: "delivered",
        queueItem: null,
        ...(eventFirst
          ? { deliveredSeq: 5, retractable: true }
          : { responseDate: Math.floor((fixture.clock.now() + serverOffset) / 1000) * 1000 }),
      };
    });
    await act(async () => send());
    const [first, second] = fixture.api.send.mock.calls.map(([, input]) => input);
    expect([
      first.expectedAgentRevision,
      second.expectedAgentRevision,
      second.clientMessageId,
    ]).toEqual([0, 4, first.clientMessageId]);
    if (!oldFirst) await act(async () => store.receiveEvent(record(2, first.clientMessageId)));
    if (!eventFirst) {
      expect(screen.getByRole("button", { name: "取り消す" })).toBeDisabled();
      await act(async () => store.receiveEvent(record(5, second.clientMessageId)));
    }
    const button = screen.getByRole("button", { name: "取り消す" });
    expect(button).toBeEnabled();
    await act(async () => fireEvent.click(button));
    expect(fixture.api.retract).toHaveBeenCalledExactlyOnceWith("c1", second.clientMessageId, 5);
  },
);

it("取り消し期限を過ぎたHTTPの受付は、発言の通知が後から届いても帯を出さない", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  fixture.api.send.mockResolvedValueOnce({
    result: "delivered",
    queueItem: null,
    deliveredSeq: 2,
    retractable: false,
  });
  await open(fixture);
  await act(async () => {
    fireEvent.change(replyBox(), { target: { value: "確認して" } });
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  const bar = () => screen.queryByRole("status", { name: "取り消しの帯" });
  expect(bar()).toBeNull();
  await act(async () => receiveDeliveredReply(fixture));
  expect(bar()).toBeNull();
  expect(fixture.api.retract).not.toHaveBeenCalled();
});

it.each([
  { condition: "履歴が先着", elapsed: 1000, recordFirst: true, open: true },
  { condition: "履歴が遅着", elapsed: 1000, recordFirst: false, open: true },
  {
    condition: "秒単位のDateだけでは期限切れと分からない",
    elapsed: 4600,
    clockOffset: 900,
    recordFirst: false,
    open: true,
  },
  { condition: "期限切れの履歴が遅着", elapsed: 5001, recordFirst: false, open: false },
  { condition: "Dateなしで観測から5秒経過", elapsed: 5001, recordFirst: true, open: false },
  {
    condition: "Dateの取得後に期限を過ぎて履歴が遅着",
    elapsed: 1000,
    lateBy: 4001,
    recordFirst: false,
    open: false,
  },
  {
    condition: "元の受付から5秒で終了",
    elapsed: 4000,
    recordFirst: true,
    expires: true,
    open: false,
  },
  { condition: "切り替えが先着", elapsed: 1000, recordFirst: true, switched: true, open: false },
] as const)("スマホで送信応答を失ってから受付番号なしで再送する: $condition", async (scenario) => {
  const data = snapshot({ agentRevision: 0 });
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  await open(fixture);
  const store = fixture.stores.get("c1")!;
  const send = () => fireEvent.click(screen.getByRole("button", { name: "送る" }));
  let record = () => {};
  fixture.api.send.mockImplementationOnce(async (_id, input) => {
    const clientId = input.clientMessageId;
    const acceptedAt =
      fixture.clock.now() + (scenario.clockOffset ?? (scenario.elapsed > 5000 ? 6000 : 0));
    record = () =>
      store.receiveEvent({
        type: "user_message",
        seq: 2,
        createdAt: acceptedAt,
        payload: {
          text: input.text,
          origin: "developer",
          images: [],
          client_ids: [clientId],
          client_receipts: [{ client_id: clientId, result: "delivered", received_at: acceptedAt }],
          retract: {
            sdk_uuid: "received",
            resume_at: null,
            first: true,
            before: { run_state: "idle", stop_reason: null, resets_at: null },
          },
        },
      });
    if (scenario.recordFirst) record();
    throw new TypeError("Failed to fetch");
  });
  await act(async () => {
    fireEvent.change(replyBox(), { target: { value: "確認して" } });
    send();
  });
  fixture.api.send.mockImplementationOnce(async () => ({
    result: "delivered",
    queueItem: null,
    ...("clockOffset" in scenario
      ? {
          responseDate:
            Math.floor((fixture.clock.now() + (scenario.clockOffset ?? 0)) / 1000) * 1000,
        }
      : "lateBy" in scenario
        ? { responseDate: fixture.clock.now() }
        : !scenario.recordFirst && !scenario.open
          ? { responseDate: fixture.clock.now() + 6000 }
          : {}),
  }));
  await act(async () => {
    fixture.clock.advance(scenario.elapsed);
    if ("switched" in scenario) {
      data.conversation = {
        ...data.conversation,
        agent: "codex",
        agentRevision: 3,
        lastSeq: 3,
      };
      store.receiveEvent({
        type: "agent_changed",
        seq: 3,
        createdAt: fixture.clock.now(),
        payload: { from: "claude", to: "codex" },
      });
      await store.refresh();
    }
    send();
  });
  const ids = fixture.api.send.mock.calls.map(([, input]) => input.clientMessageId);
  expect(ids).toEqual([ids[0], ids[0]]);
  const { lateBy } = scenario;
  if (lateBy !== undefined) await act(async () => fixture.clock.advance(lateBy));
  if (!scenario.recordFirst) await act(async () => record());
  if ("expires" in scenario) {
    expect(screen.getByRole("button", { name: "取り消す" })).toBeEnabled();
    await act(async () => fixture.clock.advance(1000));
    expect(screen.queryByRole("status", { name: "取り消しの帯" })).toBeNull();
  }
  const button = screen.queryByRole("button", { name: "取り消す" });
  const enabled = button !== null && !button.hasAttribute("disabled");
  if (button) await act(async () => fireEvent.click(button));
  expect({ enabled, undone: fixture.api.retract.mock.calls }).toEqual({
    enabled: scenario.open,
    undone: scenario.open ? [["c1", ids[0], 2]] : [],
  });
});

it.each([
  { runState: "working", header: false },
  { runState: "working", header: true },
] as const)(
  "元の発言を再送して取り消す（状態 $runState、受付番号あり $header）",
  async ({ runState, header }) => {
    const data = snapshot({ agentRevision: 0 });
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    await open(fixture);
    const store = fixture.stores.get("c1")!;
    const send = () => fireEvent.click(screen.getByRole("button", { name: "送る" }));
    fixture.api.send.mockImplementationOnce(async (_id, input) => {
      const acceptedAt = fixture.clock.now();
      store.receiveEvent({
        type: "user_message",
        seq: 2,
        createdAt: acceptedAt,
        payload: {
          text: input.text,
          origin: "developer",
          images: [],
          client_ids: [input.clientMessageId],
          client_receipts: [
            { client_id: input.clientMessageId, result: "delivered", received_at: acceptedAt },
          ],
          retract: {
            sdk_uuid: "received",
            resume_at: null,
            first: true,
            before: { run_state: "idle", stop_reason: null, resets_at: null },
          },
        },
      });
      throw new TypeError("Failed to fetch");
    });
    await act(async () => {
      fireEvent.change(replyBox(), { target: { value: "確認して" } });
      send();
    });
    expect(replyBox()).toHaveValue("確認して");
    await act(async () => {
      fixture.clock.advance(1000);
      data.conversation = { ...data.conversation, runState, lastSeq: 2 };
      store.receive({
        type: "state",
        topic: "conversation:c1",
        seq: 2,
        payload: { run_state: runState, stop_reason: null, resets_at: null },
      });
    });
    expect(store.snapshot().data?.conversation).toMatchObject({ runState, lastSeq: 2 });
    fixture.api.send.mockResolvedValueOnce({
      result: "delivered",
      queueItem: null,
      ...(header ? { deliveredSeq: 2, retractable: true } : {}),
    });
    await act(async () => send());
    const ids = fixture.api.send.mock.calls.map(([, input]) => input.clientMessageId);
    expect(ids).toEqual([ids[0], ids[0]]);
    const button = screen.queryByRole("button", { name: "取り消す" });
    if (button) await act(async () => fireEvent.click(button));
    expect({
      enabled: !!button && !button.hasAttribute("disabled"),
      retracts: fixture.api.retract.mock.calls,
    }).toEqual({ enabled: true, retracts: [["c1", ids[0], 2]] });
  },
);

it("番号を返さない初受付をスマホで取り消す", async () => {
  const offset = 0;
  const data = snapshot({ agentRevision: 0 });
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  await open(fixture);
  const store = fixture.stores.get("c1")!;
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => {
    fireEvent.change(replyBox(), { target: { value: "確認して" } });
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  fixture.api.send.mockImplementationOnce(async (_id, input) => {
    const acceptedAt = fixture.clock.now() - offset;
    store.receiveEvent({
      type: "user_message",
      seq: 2,
      createdAt: acceptedAt,
      payload: {
        text: input.text,
        origin: "developer",
        images: [],
        client_ids: [input.clientMessageId],
        client_receipts: [
          { client_id: input.clientMessageId, result: "delivered", received_at: acceptedAt },
        ],
        retract: {
          sdk_uuid: "received",
          resume_at: null,
          first: true,
          before: { run_state: "idle", stop_reason: null, resets_at: null },
        },
      },
    });
    return { result: "delivered", queueItem: null };
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
  const ids = fixture.api.send.mock.calls.map(([, input]) => input.clientMessageId);
  expect(ids).toEqual([ids[0], ids[0]]);
  const button = screen.queryByRole("button", { name: "取り消す" });
  if (button) await act(async () => fireEvent.click(button));
  expect({
    enabled: !!button && !button.hasAttribute("disabled"),
    retracts: fixture.api.retract.mock.calls,
  }).toEqual({ enabled: true, retracts: [["c1", ids[0], 2]] });
});

it.each(["送信成功", "送信失敗"] as const)(
  "遅れた再送の%sから後で押した停止の帯を保つ",
  async (result) => {
    const data = snapshot({ agentRevision: 0 });
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    await open(fixture);
    const store = fixture.stores.get("c1")!;
    fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      fireEvent.change(replyBox(), { target: { value: "確認して" } });
      fireEvent.click(screen.getByRole("button", { name: "送る" }));
    });
    let finish!: () => void;
    fixture.api.send.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = () => {
            if (result === "送信成功") resolve({ result: "delivered", queueItem: null });
            else reject(new TypeError("Failed to fetch"));
          };
        }),
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
    expect(screen.getByRole("button", { name: "取り消す" })).toBeDisabled();
    await act(async () => {
      data.conversation = { ...data.conversation, runState: "working", lastSeq: 2 };
      await store.refresh();
      fireEvent.click(screen.getByRole("button", { name: "止める" }));
    });
    expect(fixture.api.stop).toHaveBeenCalledExactlyOnceWith("c1");
    await act(async () => {
      finish();
      receiveDeliveredReply(fixture);
    });
    expect(screen.getByRole("status", { name: "取り消しの帯" })).toHaveTextContent(
      "AI を止めました",
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "取り消す" })));
    expect(fixture.api.resume).toHaveBeenCalledExactlyOnceWith("c1");
    expect(fixture.api.retract).not.toHaveBeenCalled();
    if (result === "送信失敗") {
      expect(replyBox()).toHaveValue("確認して");
      expect(screen.getByText("未送信: Failed to fetch")).toBeVisible();
    }
  },
);

it("作業中に新しく送った指示が預けられると取り消しの帯を出さない", async () => {
  const data = snapshot({ runState: "working", lastSeq: 2 });
  const fixture = conversationFixture(data, [
    userMessage(1, "始めて"),
    assistantText(2, "作業中です"),
  ]);
  let finish!: () => void;
  fixture.api.send.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => {
          const item = queued("next", "次も確認して", 1);
          data.queue = [item];
          resolve({ result: "queued", queueItem: item });
        };
      }),
  );
  await open(fixture);
  await act(async () => {
    fireEvent.change(replyBox(), { target: { value: "次も確認して" } });
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  const bar = () => screen.queryByRole("status", { name: "取り消しの帯" });
  expect(bar()).toBeNull();
  await act(async () => finish());
  expect(screen.getByText("次も確認して")).toBeVisible();
  expect(bar()).toBeNull();
  expect(fixture.api.retract).not.toHaveBeenCalled();
});

it.each([
  { date: true, delay: 4_700, wait: 10_000 },
  { date: false, delay: 0, wait: 1_000 },
])(
  "スマホで長い通信後の初受付を取り消す（前回から $wait ms、Dateあり $date、通信に $delay ms）",
  async ({ date, delay, wait }) => {
    const serverOffset = 600;
    const data = snapshot({ agentRevision: 0 });
    const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
    await open(fixture);
    const store = fixture.stores.get("c1")!;
    const send = () => fireEvent.click(screen.getByRole("button", { name: "送る" }));
    fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await act(async () => {
      fireEvent.change(replyBox(), { target: { value: "確認して" } });
      send();
    });
    let finish!: () => void;
    fixture.api.send.mockImplementationOnce(
      async (_id, input) =>
        new Promise((resolve) => {
          finish = () => {
            const acceptedAt = fixture.clock.now() + serverOffset;
            store.receiveEvent({
              type: "user_message",
              seq: 2,
              createdAt: acceptedAt,
              payload: {
                origin: "developer",
                text: input.text,
                images: [],
                client_ids: [input.clientMessageId],
                client_receipts: [
                  {
                    client_id: input.clientMessageId,
                    result: "delivered",
                    received_at: acceptedAt,
                  },
                ],
                retract: {
                  sdk_uuid: "received",
                  resume_at: null,
                  first: true,
                  before: { run_state: "idle", stop_reason: null, resets_at: null },
                },
              },
            });
            resolve({
              result: "delivered",
              queueItem: null,
              ...(date ? { responseDate: Math.floor(acceptedAt / 1_000) * 1_000 } : {}),
            });
          };
        }),
    );
    await act(async () => {
      fixture.clock.advance(wait);
      send();
    });
    await act(async () => {
      fixture.clock.advance(delay);
      finish();
    });
    const ids = fixture.api.send.mock.calls.map(([, input]) => input.clientMessageId);
    expect(ids).toEqual([ids[0], ids[0]]);
    if (delay) await act(async () => fixture.clock.advance(1000));
    const button = screen.queryByRole("button", { name: "取り消す" });
    if (button) await act(async () => fireEvent.click(button));
    expect({
      enabled: !!button && !button.hasAttribute("disabled"),
      retracts: fixture.api.retract.mock.calls,
    }).toEqual({ enabled: true, retracts: [["c1", ids[0], 2]] });
  },
);

it.each([
  { laterSend: false, hidden: false },
  { laterSend: true, hidden: false },
  { laterSend: true, hidden: true },
])(
  "遅れて届いた停止の失敗理由を表示する（後から指示を預ける $laterSend、画面を隠す $hidden）",
  async ({ laterSend, hidden }) => {
    const data = snapshot({ runState: "working", lastSeq: 2 });
    const fixture = conversationFixture(data, [
      userMessage(1, "始めて"),
      assistantText(2, "作業中です"),
    ]);
    const item = queued("next", "次も確認して", 1);
    fixture.api.send.mockImplementationOnce(async () => {
      data.queue = [item];
      return { result: "queued", queueItem: item };
    });
    let fail!: () => void;
    fixture.api.stop.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = () =>
            reject(new ConversationApiError(503, "runner_unavailable", "ランナーにつながりません"));
        }),
    );
    await open(fixture);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "止める" })));
    expect(fixture.api.stop).toHaveBeenCalledExactlyOnceWith("c1");
    if (laterSend) {
      await act(async () => {
        fireEvent.change(replyBox(), { target: { value: "次も確認して" } });
        fireEvent.click(screen.getByRole("button", { name: "送る" }));
      });
      expect(screen.getByText("次も確認して")).toBeVisible();
    }
    if (hidden) await act(async () => fixture.setVisible(false));
    await act(async () => fail());
    if (hidden) {
      expect(screen.queryByRole("alert")).toBeNull();
      await act(async () => fixture.clock.advance(3_000));
      await act(async () => fixture.setVisible(true));
    }
    expect(fixture.stores.get("c1")!.snapshot().data?.conversation.runState).toBe("working");
    expect(screen.queryByRole("status", { name: "取り消しの帯" })).toBeNull();
    expect(screen.queryByRole("alert")?.textContent).toBe(
      "AI を止められませんでした: ランナーにつながりません",
    );
  },
);

it.each(["resume", "retract", "sendNow"] as const)(
  "遅れて届いた %s の失敗理由を新しい帯の上に表示する",
  async (operation) => {
    const data = snapshot({ runState: operation === "retract" ? "idle" : "working", lastSeq: 2 });
    const fixture = conversationFixture(data, [
      userMessage(1, "始めて"),
      assistantText(2, "作業中です"),
    ]);
    const bar = () => screen.queryByRole("status", { name: "取り消しの帯" });
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    const write = (value: string) => fireEvent.change(replyBox(), { target: { value } });
    const error = new ConversationApiError(503, "runner_unavailable", "ランナーにつながりません");
    let fail!: () => void;
    const delayed = <T,>(): Promise<T> =>
      new Promise((_, reject) => {
        fail = () => reject(error);
      });
    if (operation === "resume") fixture.api.resume.mockImplementationOnce(() => delayed());
    if (operation === "retract") fixture.api.retract.mockImplementationOnce(() => delayed());
    if (operation === "sendNow") {
      data.queue = [queued("before", "先の指示", 1)];
      fixture.api.send.mockImplementationOnce(() => delayed());
    }
    await open(fixture);
    const store = fixture.stores.get("c1")!;
    if (operation === "resume") {
      await act(async () => click("止める"));
      await act(async () => {
        data.conversation = { ...data.conversation, runState: "stopped", stopReason: "user" };
        await store.refresh();
        click("取り消す");
      });
      expect(fixture.api.resume).toHaveBeenCalledExactlyOnceWith("c1");
      await act(async () => {
        write("次も確認して");
        click("送る");
      });
      expect(bar()).toHaveTextContent("送りました");
    } else if (operation === "retract") {
      await act(async () => {
        write("いまの指示");
        click("送る");
      });
      await act(async () => {
        data.conversation = { ...data.conversation, runState: "working" };
        await store.refresh();
        click("取り消す");
      });
      expect(fixture.api.retract).toHaveBeenCalledTimes(1);
      await act(async () => click("止める"));
      expect(bar()).toHaveTextContent("AI を止めました");
    } else {
      await act(async () => click("今すぐ送る"));
      expect(fixture.api.send).toHaveBeenCalledTimes(1);
      await act(async () => click("止める"));
      expect(bar()).toHaveTextContent("AI を止めました");
    }
    await act(async () => fixture.clock.advance(1_000));
    await act(async () => fail());
    const expectedBar = operation === "resume" ? "送りました" : "AI を止めました";
    expect(bar()).toHaveTextContent(expectedBar);
    expect(within(bar()!).getByRole("button", { name: "取り消す" })).toBeEnabled();
    const feedback = {
      resume: "再開できませんでした",
      retract: "取り消せませんでした",
      sendNow: "送れませんでした",
    }[operation];
    expect(screen.queryByRole("alert")?.textContent).toBe(feedback + ": ランナーにつながりません");
    await act(async () => fixture.clock.advance(3_999));
    expect(bar()).toHaveTextContent(expectedBar);
    await act(async () => fixture.clock.advance(1));
    expect(bar()).toBeNull();
  },
);

it("Dateのない遅着は正しい発言番号を送り、期限切れの拒否が来ても返事と書きかけを保つ", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await open(fixture);
  const store = fixture.stores.get("c1")!;
  const acceptedAt = fixture.clock.now();
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => {
    fireEvent.change(replyBox(), { target: { value: "確認して" } });
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  fixture.api.retract.mockRejectedValueOnce(
    new ConversationApiError(409, "conflict", "取り消せる時間を過ぎました"),
  );
  await act(async () => {
    fixture.clock.advance(6000);
    fireEvent.click(screen.getByRole("button", { name: "送る" }));
  });
  const id = fixture.api.send.mock.lastCall![1].clientMessageId;
  await act(async () =>
    store.receiveEvent({
      type: "user_message",
      seq: 2,
      createdAt: acceptedAt,
      payload: {
        origin: "developer",
        text: "確認して",
        images: [],
        client_ids: [id],
        retract: {
          sdk_uuid: "received",
          resume_at: null,
          first: true,
          before: { run_state: "idle", stop_reason: null, resets_at: null },
        },
      },
    }),
  );
  fireEvent.change(replyBox(), { target: { value: "書きかけを残す" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "取り消す" })));
  expect(fixture.api.retract).toHaveBeenCalledExactlyOnceWith("c1", id, 2);
  expect(screen.getByText("取り消せませんでした: 取り消せる時間を過ぎました")).toBeVisible();
  expect(screen.getByText("確認して")).toBeVisible();
  expect(replyBox()).toHaveValue("書きかけを残す");
});

it.each([
  { barrier: "assistant", date: false },
  { barrier: "agent", date: false },
  { barrier: "nonretractable", date: false },
  { barrier: "assistant", date: true },
  { barrier: "agent", date: true },
  { barrier: "nonretractable", date: true },
  { barrier: "snapshot", date: false },
  { barrier: "assistant", date: false, laterStop: true },
  { barrier: "assistant", date: false, timesOut: true },
  { barrier: "nonretractable", date: false, acceptedSeq: 2 },
] as const)("旧履歴の次に新しい受付が届くスマホの再送: %j", async (scenario) => {
  const { barrier, date } = scenario;
  const expected = !(
    "laterStop" in scenario ||
    "timesOut" in scenario ||
    "acceptedSeq" in scenario
  );
  const data = snapshot({ agentRevision: 0 });
  const fixture = conversationFixture(data, [userMessage(1, "始めて")]);
  await open(fixture);
  const store = fixture.stores.get("c1")!;
  const send = () => fireEvent.click(screen.getByRole("button", { name: "送る" }));
  const start = fixture.clock.now();
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await act(async () => {
    fireEvent.change(replyBox(), { target: { value: "確認して" } });
    send();
  });
  await act(async () => {
    fixture.clock.advance(600_001);
    if (barrier === "agent") {
      data.conversation = {
        ...data.conversation,
        agent: "codex",
        agentRevision: 4,
        lastSeq: 4,
      };
      await store.refresh();
    } else if (barrier === "snapshot") {
      data.conversation.lastSeq = 5;
      await store.refresh();
    }
  });
  fixture.api.send.mockResolvedValueOnce({
    result: "delivered",
    queueItem: null,
    ...(date ? { responseDate: Math.floor(fixture.clock.now() / 1_000) * 1_000 } : {}),
    ...("acceptedSeq" in scenario ? { deliveredSeq: scenario.acceptedSeq } : {}),
  });
  await act(async () => send());
  const ids = fixture.api.send.mock.calls.map(([, input]) => input.clientMessageId);
  expect(ids).toEqual([ids[0], ids[0]]);
  const record = (seq: number, acceptedAt: number) =>
    store.receiveEvent({
      type: "user_message",
      seq,
      createdAt: acceptedAt,
      payload: {
        origin: "developer",
        text: "確認して",
        images: [],
        client_ids: [ids[0]],
        client_receipts: [{ client_id: ids[0], result: "delivered", received_at: acceptedAt }],
        ...(seq === 2 && barrier === "nonretractable"
          ? {}
          : {
              retract: {
                sdk_uuid: "received",
                resume_at: null,
                first: true,
                before: { run_state: "idle", stop_reason: null, resets_at: null },
              },
            }),
      },
    });
  await act(async () => {
    if ("timesOut" in scenario) fixture.clock.advance(4000);
    record(2, start);
    store.receiveEvent(
      barrier === "nonretractable" || barrier === "snapshot"
        ? { seq: 3, createdAt: start + 1, type: "resumed", payload: { by: "developer" } }
        : assistantText(3, "初回への返事"),
    );
    if (barrier === "agent") {
      store.receiveEvent({
        seq: 4,
        createdAt: fixture.clock.now() - 1,
        type: "agent_changed",
        payload: { from: "claude", to: "codex" },
      });
    } else
      store.receiveEvent({
        seq: 4,
        createdAt: fixture.clock.now() - 1,
        type: "resumed",
        payload: { by: "developer" },
      });
  });
  const oldButton = screen.queryByRole("button", { name: "取り消す" });
  expect(oldButton && !oldButton.hasAttribute("disabled")).toBeFalsy();
  if ("laterStop" in scenario) {
    await act(async () => {
      data.conversation = { ...data.conversation, runState: "working" };
      await store.refresh();
      fireEvent.click(screen.getByRole("button", { name: "止める" }));
    });
    expect(fixture.api.stop).toHaveBeenCalledExactlyOnceWith("c1");
  }
  if ("timesOut" in scenario) await act(async () => fixture.clock.advance(1000));
  await act(async () => record(5, fixture.clock.now()));
  if ("laterStop" in scenario)
    expect(screen.getByRole("status", { name: "取り消しの帯" })).toHaveTextContent(
      "AI を止めました",
    );
  const button = screen.queryByRole("button", { name: "取り消す" });
  if (button) await act(async () => fireEvent.click(button));
  expect({
    enabled: !!button && !button.hasAttribute("disabled"),
    retracts: fixture.api.retract.mock.calls,
  }).toEqual({
    enabled: expected || "laterStop" in scenario,
    retracts: expected ? [["c1", ids[0], 5]] : [],
  });
  if ("laterStop" in scenario) expect(fixture.api.resume).toHaveBeenCalledExactlyOnceWith("c1");
});

it("（US-014）書きかけは末尾まで読み、終了タグで閉じ、開いた後は追記と確定でも表と引用位置を保つ", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "結果")]);
  await open(fixture);
  const store = fixture.stores.get("c1")!;
  const add = (text: string) =>
    act(() =>
      store.receive({ topic: "conversation:c1", seq: 0, type: "delta", payload: { text } }),
    );
  const first = "<details>\n<summary>  結果表 </summary>\n|列|値|\n|---|---|\n|名前|在庫|";
  add(first);
  expect(screen.getByText("|名前|在庫|")).toBeVisible();
  add("\n</details>");
  const header = screen.getByRole("button", { name: "結果表" });
  expect(screen.queryByRole("table")).toBeNull();
  fireEvent.click(header);
  add("\n次の文");
  expect(screen.getByRole("cell", { name: "在庫" })).toBeVisible();
  await act(async () => store.receiveEvent(assistantText(2, first + "\n</details>\n次の文")));
  expect(screen.getByRole("table").parentElement).toHaveClass("overflow-x-auto");
  expect(screen.getByText("結果表")).toHaveAttribute("data-col", "11");
  expect(screen.getByRole("cell", { name: "在庫" }).closest("tr")).toHaveAttribute(
    "data-quote-line",
    "4",
  );
  fireEvent.click(screen.getByRole("button", { name: "結果表" }));
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText("次の文")).toBeVisible();
});

it("再接続で失った追記を補って確定しても開いた節を保ち、次の書きかけは初期値で出す", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "依頼")]);
  await open(fixture);
  const store = fixture.stores.get("c1")!;
  const delta = (text: string) =>
    store.receive({ topic: "conversation:c1", seq: 1, type: "delta", payload: { text } });
  const first = "<details>\n回答\n</details>\n";
  act(() => delta(first));
  await act(async () => store.connection(false));
  await act(async () => store.connection(true));
  act(() => delta("続き"));
  fireEvent.click(screen.getByRole("button", { name: "詳細" }));
  await act(async () => {
    store.receiveEvent(assistantText(2, first + "補った文と続き"));
    delta(first.replace("回答", "別の発言"));
  });
  expect(
    screen.getAllByRole("button", { name: "詳細" }).map((el) => el.getAttribute("aria-expanded")),
  ).toEqual(["true", "false"]);
  expect(screen.getByText("回答")).toBeVisible();
  expect(screen.getByText("補った文と続き")).toBeVisible();
});

it("スマホで「…」から「状況」を開き、「会話の設定」を開いて題名を変えると、会話の上の題名が替わる", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  fireEvent.click(screen.getByRole("button", { name: "状況" }));
  fireEvent.click(await screen.findByRole("button", { name: "会話の設定" }));

  const field = screen.getByRole("textbox", { name: "題名" }) as HTMLInputElement;
  fireEvent.change(field, { target: { value: "決済 API のリトライ上限" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "変える" })));

  expect({
    requests: fixture.api.renameTitle.mock.calls,
    heading: screen.getByRole("heading", { level: 1 }).textContent,
    field: { value: field.value, readOnly: field.readOnly },
  }).toEqual({
    requests: [["c1", "決済 API のリトライ上限"]],
    heading: "決済 API のリトライ上限",
    field: { value: "決済 API のリトライ上限", readOnly: false },
  });
});

it("（US-081）スマホの「状況」のシートの「会話の設定」をタップすると会話の設定のシートが開き、閉じると会話に戻る", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  fireEvent.click(screen.getByRole("button", { name: "状況" }));
  const status = screen.getByRole("dialog", { name: "状況" });

  fireEvent.click(within(status).getByRole("button", { name: "会話の設定" }));
  const opened = screen.getByRole("dialog", { name: "会話の設定" });
  fireEvent.click(within(opened).getByRole("button", { name: "閉じる" }));

  expect({
    opened: opened.getAttribute("aria-label"),
    dialogs: screen.queryAllByRole("dialog").length,
    composer: screen.getByRole("textbox", { name: "返事" }).tagName,
  }).toEqual({ opened: "会話の設定", dialogs: 0, composer: "TEXTAREA" });
});

it("（US-081）スマホの「この会話」と「このスレッド」のシートには「会話の設定」は出ない", async () => {
  const fixture = conversationFixture(snapshot(), [userMessage(1, "始めて")]);
  await open(fixture);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  const conversationSheet = screen.getByRole("dialog", { name: "この会話" });
  const conversationMore = {
    settings: within(conversationSheet).queryByRole("button", { name: "会話の設定" }),
    status: within(conversationSheet).getByRole("button", { name: "状況" }).textContent,
  };
  cleanup();

  const thread = threadWithParent([questionItem("期限は延ばせますか?")], "延ばせますか?");
  await openThreadScreen(thread);
  fireEvent.click(screen.getByRole("button", { name: "この会話" }));
  const threadSheet = screen.getByRole("dialog", { name: "このスレッド" });
  const threadMore = {
    settings: within(threadSheet).queryByRole("button", { name: "会話の設定" }),
    status: within(threadSheet).getByRole("button", { name: "状況" }).textContent,
  };

  expect({ conversationMore, threadMore }).toEqual({
    conversationMore: { settings: null, status: "状況" },
    threadMore: { settings: null, status: "状況" },
  });
});

it("（US-081）スマホの会話で、送った指示の引用が吹き出しの中で薄いグレーの囲みに出て、「元の箇所へ」を押すと引用した箇所へ移り、戻ると押した発言へ戻る", async () => {
  const quoted = "古い表を読み取り専用にする。\n新しい表を作る。";
  const item: StockItem = {
    id: "stock-1",
    conversationId: "c1",
    images: [],
    kind: "instruction",
    text: "この 2 つは順序を逆にして",
    quote: {
      kind: "conversation",
      mode: "line",
      text: quoted,
      start: { seq: 1, line: 0, col: 0 },
      end: { seq: 1, line: 1, col: 1 },
    },
    state: "sent",
    stale: false,
    sentAt: 2,
    sentSeq: 2,
    thread: null,
  };
  const fixture = conversationFixture(snapshot({ lastSeq: 2, lastReadSeq: 2 }), [
    assistantText(1, quoted),
    {
      ...userMessage(2, formatStockInstructions([item])),
      payload: { text: formatStockInstructions([item]), images: [], origin: "stock" },
    } as Event,
  ]);
  fixture.stockApi.list.mockResolvedValue([item]);
  const { services } = appServices("/conversations/c1", {}, fixture);
  const navigation = services.navigation as ReturnType<typeof createMemoryNavigation>;
  await openPhone(services);
  const card = await screen.findByRole("group", { name: "AI の発言から" });
  const body = Array.from(card.querySelectorAll("div")).find((element) =>
    element.classList.contains("text-[13px]"),
  );
  const shown = {
    card: card.textContent,
    bubble: card.parentElement?.textContent,
    ground: card.classList.contains("bg-ground"),
    body: [body?.classList.contains("text-[13px]"), body?.classList.contains("text-muted")],
    buttons: within(card)
      .getAllByRole("button")
      .map((button) => button.textContent),
  };
  scrolled.length = 0;

  await act(async () => {
    fireEvent.click(within(card).getByRole("button", { name: "元の箇所へ" }));
  });
  const arrived = await waitFor(() => {
    expect(scrolled.length).toBeGreaterThan(0);
    return scrolled.map((element) => [element.textContent, element.className]);
  });
  const opened = navigation.current();
  scrolled.length = 0;
  await act(async () => navigation.browserBack());
  const returned = await waitFor(() => {
    expect(scrolled.length).toBeGreaterThan(0);
    return scrolled.map((element) =>
      element.textContent?.startsWith("古い表を読み取り専用にする。"),
    );
  });

  expect({ shown, opened, arrived, returned, back: navigation.current() }).toEqual({
    shown: {
      card: "古い表を読み取り専用にする。新しい表を作る。元の箇所へ",
      bubble: "古い表を読み取り専用にする。新しい表を作る。元の箇所へこの 2 つは順序を逆にして",
      ground: true,
      body: [true, true],
      buttons: ["元の箇所へ"],
    },
    opened: "/conversations/c1?seq=1&quote=1",
    arrived: [[`•→${quoted.replace("\n", "")}`, "quote-arrival"]],
    returned: [true],
    back: "/conversations/c1?seq=2",
  });
});

it("スマホで送った指示の引用から移った会話は、引用の元の記録を含む畳んだツールのまとまりを開いて、その記録だけに色を付けて上端に出す", async () => {
  const fixture = conversationFixture(snapshot({ lastSeq: 4, lastReadSeq: 4 }), [
    userMessage(1, "読んで"),
    {
      type: "tool_use",
      payload: { tool_use_id: "t1", name: "Read", input: {}, parent_tool_use_id: null },
      seq: 2,
      createdAt: 2000,
    } as never,
    {
      type: "tool_use",
      payload: { tool_use_id: "t2", name: "Grep", input: {}, parent_tool_use_id: null },
      seq: 3,
      createdAt: 2000,
    } as never,
    assistantText(4, "読みました"),
  ]);
  const navigation = createMemoryNavigation("/conversations/c1?seq=3&quote=1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          focusSeq={3}
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });
  const group = await screen.findByRole("button", { name: /Read/ });
  const arrived = () =>
    Array.from(document.querySelectorAll(".quote-arrival"), (element) => element.textContent);
  const opened = {
    expanded: group.getAttribute("aria-expanded"),
    arrived: arrived(),
    scrolled: scrolled.map((element) => element.textContent),
  };

  fireEvent.click(group);

  expect({ opened, collapsed: arrived() }).toEqual({
    opened: { expanded: "true", arrived: ["● Grep()"], scrolled: ["● Grep()"] },
    collapsed: [],
  });
});

const sentStock = (id: string, quote: StockItem["quote"], text: string, stale = false) =>
  ({
    id,
    conversationId: "c1",
    images: [],
    kind: "instruction",
    text,
    quote,
    state: "sent",
    stale,
    sentAt: 2,
    sentSeq: 2,
    thread: null,
  }) satisfies StockItem;

async function openSent(items: StockItem[]) {
  const text = formatStockInstructions(items);
  const fixture = conversationFixture(snapshot({ lastSeq: 2, lastReadSeq: 2 }), [
    assistantText(1, "調べました"),
    { ...userMessage(2, text), payload: { text, images: [], origin: "stock" } } as Event,
  ]);
  fixture.stockApi.list.mockResolvedValue(items);
  const navigation = createMemoryNavigation("/conversations/c1");
  await act(async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ConversationScreen
          id="c1"
          tail={false}
          services={fixture.services}
          navigation={navigation}
        />
      </SWRConfig>,
    );
  });
  return navigation;
}

it("スマホで古くなったファイルの引用の囲みは、位置の行を見出しにして「箇所が古くなっています」を出し、「元の箇所へ」でそのファイルを開く", async () => {
  const navigation = await openSent([
    sentStock(
      "stock-1",
      {
        kind: "file",
        mode: "line",
        text: "await reserve(tx, id);",
        path: "src/order/confirm.ts",
        start: { line: 5, col: 0 },
        end: { line: 5, col: 21 },
      },
      "期限は設定値から",
      true,
    ),
  ]);
  const card = await screen.findByRole("group", { name: "src/order/confirm.ts 5 行目" });
  const text = card.textContent;

  fireEvent.click(within(card).getByRole("button", { name: "元の箇所へ" }));

  expect({ text, opened: navigation.current() }).toEqual({
    text: "src/order/confirm.ts 5 行目箇所が古くなっています元の箇所へawait reserve(tx, id);",
    opened: "/conversations/c1/file?path=src%2Forder%2Fconfirm.ts&line=5",
  });
});

it("スマホでターミナルの引用の囲みには「元の箇所へ」を出さない", async () => {
  await openSent([
    sentStock(
      "stock-1",
      { kind: "terminal", mode: "line", text: "npm test" },
      "落ちた理由を調べて",
    ),
  ]);
  const card = await screen.findByRole("group", { name: "ターミナルの出力から" });

  expect({ text: card.textContent, buttons: within(card).queryAllByRole("button") }).toEqual({
    text: "ターミナルの出力からnpm test",
    buttons: [],
  });
});

it("スマホで 2 行を超えるファイルの引用の囲みは、位置の見出しの行に「元の箇所へ」を置いたまま先頭 2 行と「… 残り n 行 (押すと開く)」の行で畳まれ、押すと全文が開く", async () => {
  await openSent([
    sentStock(
      "stock-1",
      {
        kind: "file",
        mode: "line",
        text: "await reserve(tx, id);\nawait commit(tx);\nawait push(tx);",
        path: "src/order/confirm.ts",
        start: { line: 5, col: 0 },
        end: { line: 7, col: 1 },
      },
      "期限は設定値から",
    ),
  ]);
  const card = await screen.findByRole("group", { name: "src/order/confirm.ts 5〜7 行目" });
  const folded = card.textContent;

  fireEvent.click(within(card).getByRole("button", { name: "… 残り 1 行 (押すと開く)" }));

  expect({
    folded,
    opened: card.textContent,
    buttons: within(card)
      .getAllByRole("button")
      .map((button) => button.textContent),
  }).toEqual({
    folded:
      "src/order/confirm.ts 5〜7 行目元の箇所へawait reserve(tx, id);\nawait commit(tx);… 残り 1 行 (押すと開く)",
    opened:
      "src/order/confirm.ts 5〜7 行目元の箇所へawait reserve(tx, id);\nawait commit(tx);\nawait push(tx);",
    buttons: ["元の箇所へ"],
  });
});

it("（US-081）スマホの会話で、会話から引用した文の「元の箇所へ」は引用の下の行にあり、2 行を超える引用は先頭 2 行と「… 残り n 行 (押すと開く)」の行で畳まれ、押すと全文が開く", async () => {
  const long = ["手順 1", "手順 2", "手順 3"].join("\n");
  await openSent([
    sentStock(
      "stock-1",
      {
        kind: "conversation",
        mode: "line",
        text: long,
        start: { seq: 1, line: 0, col: 0 },
        end: { seq: 1, line: 0, col: 1 },
      },
      "夜間の処理は止めずに",
    ),
  ]);
  const card = await screen.findByRole("group", { name: "AI の発言から" });
  const foldButton = within(card).getByRole("button", { name: "… 残り 1 行 (押すと開く)" });
  const jumpButton = within(card).getByRole("button", { name: "元の箇所へ" });
  const folded = {
    text: card.textContent,
    sameRow: foldButton.parentElement === jumpButton.parentElement,
    buttons: within(card)
      .getAllByRole("button")
      .map((button) => button.textContent),
  };

  fireEvent.click(foldButton);

  expect({
    folded,
    opened: {
      text: card.textContent,
      buttons: within(card)
        .getAllByRole("button")
        .map((button) => button.textContent),
    },
  }).toEqual({
    folded: {
      text: "手順 1手順 2… 残り 1 行 (押すと開く)元の箇所へ",
      sameRow: true,
      buttons: ["… 残り 1 行 (押すと開く)", "元の箇所へ"],
    },
    opened: {
      text: "手順 1手順 2手順 3元の箇所へ",
      buttons: ["元の箇所へ"],
    },
  });
});

it("（US-093）スマホのスレッドの会話には、概要があっても上の帯を出さない", async () => {
  const fixture = threadWithParent([], "期限は?");
  const progress = vi.fn(async () => ({
    conversationId: "t1",
    activity: null,
    readError: null,
    timeline: {
      defaultTreeId: null,
      trees: [],
      tasks: [],
      history: [],
      recap: {
        at: 0,
        purpose: "期限を決める",
        status: "期限を調べた",
        decisions: [],
        pending: [],
        next: [],
      },
      reports: [],
      comments: [],
      unresolvedComments: [],
    },
  }));
  fixture.services.progress = progress;
  await openThreadScreen(fixture);
  await screen.findByRole("region", { name: "スレッドの見出し" });
  await act(async () => {});

  expect(screen.queryByRole("button", { name: /^目的/ })).toBeNull();
  expect(screen.getByRole("region", { name: "スレッドの見出し" })).toBeVisible();
});

it("接続先の変更で返事が断られたら再送せず、書きかけを保って新しい接続先を表示する", async () => {
  const data = snapshot({ agent: "claude", apiProvider: "default", agentRevision: 0 });
  const fixture = conversationFixture(data);
  fixture.api.send.mockImplementationOnce(async () => {
    data.conversation = { ...data.conversation, apiProvider: "ollama-cloud", agentRevision: 2 };
    throw new ConversationApiError(
      409,
      "conflict",
      "AI の設定が変更されました。送り先を確認して、もう一度送ってください。",
    );
  });
  await open(fixture);
  fireEvent.change(replyBox(), { target: { value: "続き" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "送る" })));
  expect(screen.getByText("Claude Code (Ollama Cloud)")).toBeVisible();
  expect({ sent: fixture.api.send.mock.calls.length, text: replyBox().value }).toEqual({
    sent: 1,
    text: "続き",
  });
});

it("（US-029）スマホの届く前の指示の行に「届いていない指示」の札が出ない", async () => {
  const data = snapshot({ runState: "working" });
  data.queue = [queued("q1", "BOM 付きのときも確かめて", 1)];
  await open(conversationFixture(data, [userMessage(1, "実装して")]), true);

  expect({
    row: screen.getByText("BOM 付きのときも確かめて").parentElement?.textContent,
    badge: screen.queryByText("届いていない指示"),
  }).toEqual({ row: "BOM 付きのときも確かめて今すぐ送る取り消す", badge: null });
});

it("（US-029）スマホの会話で、AI が作業中でも、作業中であることや指示が作業の終わりに届くことを説明する文は出ない", async () => {
  const data = snapshot({ runState: "working" });
  data.queue = [queued("q1", "BOM 付きのときも確かめて", 1)];
  await open(conversationFixture(data, [userMessage(1, "実装して")]), true);
  const main = screen.getByRole("main");

  expect({
    working: within(main).getByLabelText("作業中の状況").textContent,
    queue: screen.getByText("BOM 付きのときも確かめて").textContent,
    explains: /作業中|作業の終わり|終わりに届|届きます/.test(main.textContent ?? ""),
  }).toEqual({
    working: "· 考え中… (1分39秒)",
    queue: "BOM 付きのときも確かめて",
    explains: false,
  });
});

describe("設計と実装の会話", () => {
  const turnEnd = (seq: number): Event =>
    ({
      type: "turn_end",
      seq,
      createdAt: seq * 1000,
      payload: {
        subtype: "success",
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
        duration_ms: 0,
        permission_denials: 0,
      },
    }) as Event;
  const implementationMessage = (seq: number, text: string): Event =>
    ({
      type: "user_message",
      seq,
      createdAt: seq * 1000,
      payload: { text, images: [], origin: "implementation" },
    }) as Event;

  async function renderWith(
    fixture: ReturnType<typeof conversationFixture>,
    navigation = createMemoryNavigation("/conversations/c1"),
  ) {
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            focusSeq={null}
            services={fixture.services}
            navigation={navigation}
          />
        </SWRConfig>,
      );
    });
    await screen.findByRole("textbox", { name: "返事" });
    return navigation;
  }

  it("スマホでも元の会話の AI が作った番の末尾に作った会話へのリンクが並び、タップすると同じタブで開く", async () => {
    const data: Snapshot = {
      ...snapshot(),
      relatedConversations: [
        {
          id: "created-12",
          title: "#12 予約の重複を直す",
          anchorSeq: 2,
        },
        {
          id: "created-13",
          title: "#13 取消の期限を直す",
          anchorSeq: 2,
        },
      ],
    };
    const fixture = conversationFixture(data, [
      userMessage(1, "issue #12 と #13 を別々の会話で進めて"),
      assistantText(2, "issue ごとに会話を分けました。"),
      turnEnd(3),
    ]);
    const navigation = await renderWith(fixture);
    const open = vi.spyOn(navigation, "open");
    const resume = vi.spyOn(fixture.services.actions, "resume");
    const links = screen.getAllByRole("button", { name: /^作った会話へ　/ });
    expect(links.map((link) => link.textContent)).toEqual([
      "作った会話へ　#12 予約の重複を直す",
      "作った会話へ　#13 取消の期限を直す",
    ]);
    expect(links[0]).toHaveClass("text-accent");
    expect(links[0]).toHaveClass("underline");
    expect(
      links[0]!.compareDocumentPosition(screen.getByText("issue ごとに会話を分けました。")),
    ).toBe(Node.DOCUMENT_POSITION_PRECEDING);
    fireEvent.click(links[0]!);
    expect(open).toHaveBeenCalledWith("/conversations/created-12");
    expect(resume).not.toHaveBeenCalled();
  });

  it("実装の指示は同じ会話で「mantra」の発言として左側に Markdown で出し、設計と実装の会話のリンクは出さない", async () => {
    const text =
      "**予約の取消期限**を実装してください。\n設計書　docs/design/booking.md\n1. 実装スキル　api-build";
    const data: Snapshot = {
      ...snapshot({ title: "予約の取消期限の設計" }),
      currentStage: "implement",
      relatedConversations: [],
    };
    const fixture = conversationFixture(data, [
      implementationMessage(1, text),
      assistantText(2, "設計書を確認しました。"),
    ]);
    await renderWith(fixture);
    expect(screen.getByText(/^mantra/)).toBeVisible();
    expect(screen.getByText("予約の取消期限")).toHaveClass("font-bold");
    const body = document.getElementById("event-1")!;
    expect(body.textContent).toContain("予約の取消期限を実装してください。");
    expect(body.textContent).toContain("設計書　docs/design/booking.md");
    expect(body.textContent).not.toContain("**");
    expect(screen.queryByText("あなた")).toBeNull();
    expect(screen.queryByRole("button", { name: /の会話へ　/ })).toBeNull();
  });

  it("設計完了の会話では上部に「設計完了」と出し、判断待ちや次の工程に移ると出さない", async () => {
    const completed: Snapshot = {
      ...snapshot({ runState: "idle" }),
      currentStage: "design_completed",
      relatedConversations: [],
    };
    const first = conversationFixture(completed, []);
    await renderWith(first);
    expect(screen.getByText("設計完了")).toBeVisible();
    cleanup();

    const waiting: Snapshot = {
      ...snapshot({ runState: "waiting_answer" }),
      currentStage: "design_completed",
      relatedConversations: [],
    };
    const second = conversationFixture(waiting, [
      userMessage(1, "期限を決めて"),
      question(2, ["30 分", "1 時間"]),
    ]);
    await renderWith(second);
    expect(screen.queryByText("設計完了")).toBeNull();
    expect(screen.getByText(/期限はどうしますか/)).toBeVisible();
    cleanup();

    const next: Snapshot = {
      ...snapshot({ runState: "idle" }),
      currentStage: "implement",
      relatedConversations: [],
    };
    const third = conversationFixture(next, []);
    await renderWith(third);
    expect(screen.queryByText("設計完了")).toBeNull();
  });
});

describe("マージ承認の会話", () => {
  it("工程がマージ承認のときだけ「マージ」と「PRマージ」を出し、マージを押すと確認なしで列に並べてマージ待ちを出す", async () => {
    const normal = conversationFixture(snapshot(), [userMessage(1, "調べて")]);
    await open(normal);
    expect(screen.queryByRole("button", { name: "マージ" })).toBeNull();
    expect(screen.queryByRole("button", { name: "PRマージ" })).toBeNull();
    cleanup();

    const data = snapshot();
    data.currentStage = "merge_approval";
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    fixture.api.merge.mockImplementationOnce(async () => {
      data.merge = { state: "queued", position: 2 };
      return { result: "queued", position: 2 };
    });
    const navigation = createMemoryNavigation("/conversations/c1");
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={navigation}
          />
        </SWRConfig>,
      );
    });
    expect(await screen.findByRole("button", { name: "PRマージ" })).toBeVisible();
    const button = screen.getByRole("button", { name: "マージ" });
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(fixture.api.merge).toHaveBeenCalledWith("c1"));
    expect(await screen.findByRole("status")).toHaveTextContent("マージ待ちです (2番目)");
    expect(screen.queryByRole("button", { name: "マージ" })).toBeNull();
    expect(fixture.services.flash).not.toHaveBeenCalled();
    expect(navigation.current()).toBe("/conversations/c1");
  });

  it("PRマージを押すと確認なしで PR の作成を頼み、状態の文を出す", async () => {
    const data = snapshot();
    data.currentStage = "merge_approval";
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    fixture.api.prMerge.mockImplementationOnce(async () => {
      data.prMerge = { state: "creating", number: null, reason: null, cause: null };
      return { result: "started" };
    });
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    const button = await screen.findByRole("button", { name: "PRマージ" });
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(fixture.api.prMerge).toHaveBeenCalledWith("c1"));
    expect(await screen.findByRole("status")).toHaveTextContent("PR を作っています…");
    expect(screen.queryByRole("button", { name: "マージ" })).toBeNull();
  });

  it("（US-093）PR の自動マージの CI 待ちとマージ中の状態の文と回る印を出す", async () => {
    const waitingData = snapshot();
    waitingData.currentStage = "pr";
    waitingData.prMerge = { state: "waiting_ci", number: 12, reason: null, cause: null };
    const waitingFixture = conversationFixture(waitingData, [userMessage(1, "調べて")]);
    let first!: ReturnType<typeof render>;
    await act(async () => {
      first = render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={waitingFixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    const waiting = await screen.findByRole("status");
    expect({
      text: waiting.textContent,
      mark: waiting.querySelector('[aria-hidden="true"]')?.textContent ?? null,
      doing: waiting.className.includes("text-doing"),
    }).toEqual({ text: "PR #12 の CI を待っています", mark: null, doing: false });
    first.unmount();

    const mergingData = snapshot();
    mergingData.currentStage = "pr";
    mergingData.prMerge = { state: "merging", number: 12, reason: null, cause: null };
    const mergingFixture = conversationFixture(mergingData, [userMessage(1, "調べて")]);
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={mergingFixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    const merging = await screen.findByRole("status");
    expect({
      text: merging.textContent,
      mark: merging.querySelector('[aria-hidden="true"]')?.textContent ?? null,
      doing: merging.className.includes("text-doing"),
    }).toEqual({ text: "· PR #12 をマージしています", mark: "·", doing: true });
  });

  it("PR の自動マージが人間の判断待ちのときは理由と「もう一度 PR のマージを続ける」を出し、押すと続ける", async () => {
    const data = snapshot();
    data.currentStage = "pr";
    data.prMerge = {
      state: "waiting_human",
      number: 12,
      reason: "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
      cause: null,
    };
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "PR のレビューが必要です。レビューが承認されたら、自動でマージを続けます。",
    );
    const button = screen.getByRole("button", { name: "もう一度 PR のマージを続ける" });
    await act(async () => {
      fireEvent.click(button);
    });
    await waitFor(() => expect(fixture.api.prMerge).toHaveBeenCalledWith("c1"));
  });

  it("PR の自動マージが人間の判断待ちで PR が無いときは、理由と 2 つのマージのボタンを出す", async () => {
    const data = snapshot();
    data.currentStage = "merge_approval";
    data.prMerge = {
      state: "waiting_human",
      number: null,
      reason: "PR を作れませんでした。もう一度「PRマージ」を押すか、会話に指示を送ってください。",
      cause: null,
    };
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "PR を作れませんでした。もう一度「PRマージ」を押すか、会話に指示を送ってください。",
    );
    expect(screen.getByRole("button", { name: "マージ" })).toBeVisible();
    expect(screen.getByRole("button", { name: "PRマージ" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "もう一度 PR のマージを続ける" })).toBeNull();
  });

  it("マージが済んだ会話の画面には、マージした文と閉じられなかった issue の文を出す", async () => {
    const data = snapshot();
    data.currentStage = "done";
    data.merge = { state: "merged", failedIssues: [13] };
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    expect(await screen.findByText("期限を決める を main にマージしました")).toBeVisible();
    expect(screen.getByText("issue #13 を閉じられませんでした")).toBeVisible();
  });

  it("（US-093）マージ中の会話の画面には、工程が完了でも「マージしています… (<経過>)」と段階の文を出し、経過を読み上げない", async () => {
    const data = snapshot();
    data.currentStage = "done";
    data.merge = { state: "merging", startedAt: 88_000, phase: "pushing", issue: null };
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    const text = await screen.findByText(/マージしています…/);
    expect(text.textContent).toContain("マージしています… (12秒)");
    expect({
      buttons: screen.queryAllByRole("button", { name: /マージ/ }),
      elapsedLive: screen.getByText("12秒").getAttribute("aria-live"),
      phase: screen.getByRole("status").textContent,
    }).toEqual({
      buttons: [],
      elapsedLive: "off",
      phase: "origin へ push しています",
    });
    await act(async () => {
      fixture.clock.advance(1000);
    });
    expect(screen.getByText(/マージしています…/).textContent).toContain("マージしています… (13秒)");
  });

  it("（US-093）マージに失敗した会話の画面には失敗の文と高さ 44px の「もう一度マージする」ボタンを出し、押すと確認なしでマージする", async () => {
    const data = snapshot();
    data.currentStage = "merge_approval";
    data.merge = { state: "failed", error: "マージできませんでした。理由" };
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("マージできませんでした。理由");
    expect(screen.queryByRole("button", { name: "マージ" })).toBeNull();
    const retry = screen.getByRole("button", { name: "もう一度マージする" });
    expect(retry.className).toContain("min-h-[44px]");
    fixture.api.merge.mockResolvedValueOnce({ result: "queued", position: 1 });
    await act(async () => {
      fireEvent.click(retry);
    });
    await waitFor(() => expect(fixture.api.merge).toHaveBeenCalledWith("c1"));
    expect(fixture.services.flash).not.toHaveBeenCalled();
  });

  it("（US-093）マージの応答が期限を過ぎても、読み直した状態がマージ中なら失敗を出さずマージ中の表示を続ける", async () => {
    const data = snapshot();
    data.currentStage = "merge_approval";
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    fixture.api.merge.mockImplementationOnce(async () => {
      data.merge = { state: "merging", startedAt: 88_000, phase: "preparing", issue: null };
      throw new Error("マージの応答がありませんでした。");
    });
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    const button = await screen.findByRole("button", { name: "マージ" });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(await screen.findByText(/マージしています…/)).toBeVisible();
    expect(screen.queryByText("マージの応答がありませんでした。")).toBeNull();
    expect(fixture.services.flash).not.toHaveBeenCalled();
  });

  it("（US-093）マージの API が失敗して読み直した状態が失敗なら、失敗の枠に文を出しフラッシュには出さない", async () => {
    const data = snapshot();
    data.currentStage = "merge_approval";
    data.merge = { state: "failed", error: "前の失敗" };
    const fixture = conversationFixture(data, [userMessage(1, "調べて")]);
    fixture.api.merge.mockImplementationOnce(async () => {
      data.merge = { state: "failed", error: "新しい失敗" };
      throw new Error("マージの応答がありませんでした。");
    });
    await act(async () => {
      render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <ConversationScreen
            id="c1"
            tail={false}
            services={fixture.services}
            navigation={createMemoryNavigation("/conversations/c1")}
          />
        </SWRConfig>,
      );
    });
    const retry = await screen.findByRole("button", { name: "もう一度マージする" });
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(await screen.findByText("新しい失敗")).toBeVisible();
    expect(screen.queryByText("マージの応答がありませんでした。")).toBeNull();
    expect(fixture.services.flash).not.toHaveBeenCalled();
  });
});

it("（US-016）スマホで「質問をキャンセル」の行を押すと、待っている質問がキャンセルされ、AI が止まり、通常会話に戻れる", async () => {
  const fixture = conversationFixture(snapshot({ runState: "waiting_answer" }), [
    userMessage(1, "期限を決めて"),
    question(2, ["30 分", "1 時間"]),
  ]);
  await open(fixture);
  const cancel = screen.getByRole("button", { name: "質問をキャンセル" });
  expect({
    height: cancel.className.includes("min-h-[44px]"),
    wait: cancel.className.includes("text-wait"),
  }).toEqual({ height: true, wait: true });
  await act(async () => fireEvent.click(cancel));
  expect(fixture.api.cancelQuestion).toHaveBeenCalledWith("c1");
  await act(async () =>
    fixture.stores.get("c1")!.receiveEvent({
      type: "stopped",
      payload: { reason: "user", question_cancelled: true },
      seq: 3,
      createdAt: 3000,
    } as never),
  );
  const group = screen.getByRole("group", { name: "Q1" });
  expect({
    cancel: screen.queryByRole("button", { name: "質問をキャンセル" }),
    send: screen.queryByRole("button", { name: /回答をまとめて送る/ }),
    separator: screen.getByText("質問をキャンセルしました").textContent,
    options: within(group)
      .getAllByRole("button")
      .map((button) => ({
        text: button.textContent,
        pressed: button.getAttribute("aria-pressed"),
        disabled: (button as HTMLButtonElement).disabled,
      })),
    replyDisabled: replyBox().disabled,
  }).toEqual({
    cancel: null,
    send: null,
    separator: "質問をキャンセルしました",
    options: [
      { text: "A. 30 分", pressed: "false", disabled: true },
      { text: "B. 1 時間", pressed: "false", disabled: true },
    ],
    replyDisabled: false,
  });
});

describe("worktree の準備の表示", () => {
  const preparation = (
    values: Partial<NonNullable<Snapshot["worktreePreparation"]>> = {},
  ): NonNullable<Snapshot["worktreePreparation"]> => ({
    state: "preparing",
    phase: "creating",
    startedAt: 100_000,
    finishedAt: null,
    error: null,
    notice: null,
    ...values,
  });
  it("作成中の会話では、上の帯の下に状態を出し、本文の末尾に段階の行を role=status、経過を aria-live=off で出し、今すぐ送るを出さない", async () => {
    const fixture = conversationFixture(
      {
        ...snapshot(),
        worktreePreparation: preparation(),
        queue: [
          {
            id: "q1",
            position: 1,
            text: "依存を入れてからテストを流して",
            images: [],
            stockItemId: null,
            clientId: null,
            createdAt: 1,
          },
        ],
      },
      [],
    );
    await open(fixture);
    expect(screen.getAllByRole("status").map((element) => element.textContent)).toContain(
      "チェックアウトとリポジトリのフックを実行しています",
    );
    expect(
      Array.from(document.querySelectorAll('[aria-live="off"]')).map(
        (element) => element.textContent,
      ),
    ).toContain("(0秒)");
    expect(screen.getByText("worktree を作成中".replace("worktree", "worktree"))).toBeTruthy();
    expect(screen.getByText("依存を入れてからテストを流して")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "今すぐ送る" })).toBeNull();
  });
  it("作成中の空の会話では、作成が終わってから AI が始まる案内を出す", async () => {
    const fixture = conversationFixture({ ...snapshot(), worktreePreparation: preparation() }, []);
    await open(fixture);
    expect(
      screen.getByText(
        "指示を書いて送ると、作成が終わってから AI が始めます。入力欄の左の + で、画像を添えられます。",
      ),
    ).toBeTruthy();
  });
  it("失敗した会話では、失敗の文を role=alert で出し、作り直しの行をキーボードで実行できる", async () => {
    const fixture = conversationFixture(
      {
        ...snapshot(),
        worktreePreparation: preparation({
          state: "failed",
          phase: null,
          finishedAt: 200_000,
          error: "fatal: hook failed",
        }),
      },
      [],
    );
    await open(fixture);
    expect(screen.getByRole("alert").textContent).toBe(
      "worktree を作成できませんでした: fatal: hook failed",
    );
    expect(screen.getByText("worktree を作成できませんでした")).toBeTruthy();
    expect(
      screen.queryByText(
        "指示を書いて送ると、AI が作業を始めます。入力欄の左の + で、画像とスキルを添えられます。",
      ),
    ).toBeNull();
    const retry = screen.getByRole("button", { name: "worktree を作り直す" });
    retry.focus();
    const user = userEvent.setup();
    await user.keyboard("{Enter}");
    expect(fixture.api.retryWorktree).toHaveBeenCalledWith("c1");
  });
  it("失敗した会話では、預けた指示があっても通常の空の会話の案内を出さない", async () => {
    const fixture = conversationFixture(
      {
        ...snapshot(),
        worktreePreparation: preparation({
          state: "failed",
          phase: null,
          finishedAt: 200_000,
          error: "fatal: hook failed",
        }),
        queue: [
          {
            id: "q1",
            position: 1,
            text: "失敗中に預けた指示",
            images: [],
            stockItemId: null,
            clientId: null,
            createdAt: 1,
          },
        ],
      },
      [],
    );
    await open(fixture);
    expect(screen.getByText("失敗中に預けた指示")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toBe(
      "worktree を作成できませんでした: fatal: hook failed",
    );
    expect(
      screen.queryByText(
        "指示を書いて送ると、AI が作業を始めます。入力欄の左の + で、画像とスキルを添えられます。",
      ),
    ).toBeNull();
  });
  it("既定ブランチを取得できなかった会話では、記録が無いあいだ本文の末尾に注意の行を出し、最初の指示が届くと消す", async () => {
    const notice = "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました";
    const fixture = conversationFixture(
      {
        ...snapshot(),
        worktreePreparation: preparation({
          state: "ready",
          phase: null,
          finishedAt: 200_000,
          notice,
        }),
      },
      [],
    );
    await open(fixture);
    expect(screen.getByText(notice)).toBeTruthy();
    await act(async () => fixture.stores.get("c1")!.receiveEvent(userMessage(1, "最初の指示")));
    expect(screen.queryByText(notice)).toBeNull();
  });
  it("定期タスクの配達で始めた会話では、記録があっても本文の末尾に注意の行を出し、会話を終了すると消す", async () => {
    const notice = "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました";
    const scheduleEvent = {
      type: "user_message",
      payload: { text: "定期タスクの指示", images: [], origin: "schedule" },
      seq: 1,
      createdAt: 1000,
    } as Event;
    const shown = conversationFixture(
      {
        ...snapshot(),
        worktreePreparation: preparation({
          state: "ready",
          phase: null,
          finishedAt: 200_000,
          notice,
        }),
      },
      [scheduleEvent],
    );
    await open(shown);
    expect(screen.getByText(notice)).toBeTruthy();
    cleanup();
    const ended = conversationFixture(
      {
        ...snapshot({ ended: true }),
        worktreePreparation: preparation({
          state: "ready",
          phase: null,
          finishedAt: 200_000,
          notice,
        }),
      },
      [scheduleEvent],
    );
    await open(ended);
    expect(screen.queryByText(notice)).toBeNull();
  });
});

it("定期タスクから届いた指示は「定期タスク」の札で左に出し、本文を Markdown として整える", async () => {
  const fixture = conversationFixture(snapshot(), [
    {
      type: "user_message",
      payload: {
        text: "定期タスク「確認」(id: t1) から届いた指示です。次の指示を実行してください。\n\n**状態を見て**",
        images: [],
        origin: "schedule",
      },
      seq: 1,
      createdAt: 1000,
    } as Event,
  ]);
  await open(fixture);
  expect(screen.getByText("定期タスク")).toBeInTheDocument();
  expect(screen.getByText("状態を見て")).toHaveClass("font-bold");
});

function threadWithAssistant(text: string, patch: Partial<Snapshot["conversation"]> = {}) {
  const thread = snapshot({ id: "t1", kind: "thread", title: "期限の質問", ...patch });
  const fixture = conversationFixture(thread, [assistantText(1, text)]);
  const parent = snapshot({ title: "予約の会話" });
  fixture.api.get.mockImplementation(async (id: string) =>
    structuredClone(id === "c1" ? parent : thread),
  );
  return fixture;
}

it("（US-081）スマホのスレッドの会話で AI の文を長押しして選ぶと、帯に「選んだ範囲」と「引用」が出て、「引用」を押すと引用を上に表示した返信の入力シートが開き、選択と帯が消える", async () => {
  const fixture = threadWithAssistant("延ばせます");
  await openThreadScreen(fixture);
  selectText("延ばせます", 0, 5);
  const band = await screen.findByText(/^選んだ範囲/);
  const quote = screen.getByRole("button", { name: "引用" });
  const before = {
    band: band.textContent,
    buttons: within(band.parentElement!)
      .getAllByRole("button")
      .map((button) => button.textContent),
    height: quote.className.split(" ").includes("h-11"),
    selected: document.getSelection()!.toString(),
  };
  fireEvent.click(quote);
  await act(async () => {});
  const dialog = screen.getByRole("dialog", { name: "返信" });
  const box = within(dialog).getByRole("textbox", { name: "返信" }) as HTMLTextAreaElement;
  expect({
    before,
    target: within(dialog).getByText("スレッド: 期限の質問").textContent,
    quoted: within(dialog).getByText("延ばせます").textContent,
    text: box.value,
    reply: replyBox().value,
    band: screen.queryByText(/^選んだ範囲/),
    selected: document.getSelection()!.toString(),
  }).toEqual({
    before: {
      band: "選んだ範囲: 延ばせます",
      buttons: ["引用"],
      height: true,
      selected: "延ばせます",
    },
    target: "スレッド: 期限の質問",
    quoted: "延ばせます",
    text: "",
    reply: "",
    band: null,
    selected: "",
  });
});

it("（US-081）スマホのスレッドの会話で「引用」を押して開いた返信の入力シートに本文を書いて送ると、スレッドのあなたの発言に引用の行と本文が並び、スレッドの AI に届く", async () => {
  const fixture = threadWithAssistant("延ばせます");
  await openThreadScreen(fixture);
  selectText("延ばせます", 0, 5);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  const dialog = screen.getByRole("dialog", { name: "返信" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "返信" }), {
    target: { value: "409 に揃えて。" },
  });
  await act(async () => fixture.clock.advance(500));
  const saved = fixture.api.saveDraft.mock.calls.at(-1)?.[1].text;
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "送る" }));
  });
  const store = fixture.stores.get("t1")!;
  await act(async () => {
    store.receiveEvent({
      type: "user_message",
      seq: 2,
      createdAt: fixture.clock.now(),
      payload: {
        text: "> 延ばせます\n\n409 に揃えて。",
        images: [],
        origin: "developer",
        client_ids: [fixture.api.send.mock.lastCall![1].clientMessageId],
      },
    } as Event);
  });
  expect({
    saved,
    sent: fixture.api.send.mock.calls.map(([id, body]) => [id, body.text]),
    dialog: screen.queryByRole("dialog", { name: "返信" }),
    reply: replyBox().value,
    you: youBubbles().map((bubble) => bubble.textContent),
  }).toEqual({
    saved: "409 に揃えて。",
    sent: [["t1", "> 延ばせます\n\n409 に揃えて。"]],
    dialog: null,
    reply: "",
    you: ["延ばせます409 に揃えて。"],
  });
});

it("（US-081）スマホのスレッドの会話で書きかけがあるときは、引用を押すと本文だけが入力シートに出て、先頭の引用は置き換わる", async () => {
  const thread = {
    ...snapshot({ id: "t1", kind: "thread", title: "期限の質問" }),
    draft: {
      text: "> 古い引用\n\n409 に揃えて。",
      images: [],
      updatedAt: 1,
      updatedBy: "other",
    },
  };
  const fixture = conversationFixture(thread, [assistantText(1, "延ばせます")]);
  const parent = snapshot({ title: "予約の会話" });
  fixture.api.get.mockImplementation(async (id: string) =>
    structuredClone(id === "c1" ? parent : thread),
  );
  await openThreadScreen(fixture);
  selectText("延ばせます", 0, 5);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  const dialog = screen.getByRole("dialog", { name: "返信" });
  const box = within(dialog).getByRole("textbox", { name: "返信" }) as HTMLTextAreaElement;
  const shown = {
    text: box.value,
    quoted: within(dialog).getByText("延ばせます").textContent,
  };
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "送る" }));
  });
  expect({
    shown,
    sent: fixture.api.send.mock.calls.map(([, body]) => body.text),
  }).toEqual({
    shown: { text: "409 に揃えて。", quoted: "延ばせます" },
    sent: ["> 延ばせます\n\n409 に揃えて。"],
  });
});

it("（US-081）スマホのスレッドの会話で引用だけの返信を送れる", async () => {
  const fixture = threadWithAssistant("延ばせます");
  await openThreadScreen(fixture);
  selectText("延ばせます", 0, 5);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  await act(async () => {});
  const dialog = screen.getByRole("dialog", { name: "返信" });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "送る" }));
  });
  expect({
    sent: fixture.api.send.mock.calls.map(([id, body]) => [id, body.text]),
    dialog: screen.queryByRole("dialog", { name: "返信" }),
    reply: replyBox().value,
  }).toEqual({
    sent: [["t1", "> 延ばせます\n\n"]],
    dialog: null,
    reply: "",
  });
});

it("（US-081）スマホのスレッドの会話で返信の入力シートからの送信に失敗すると、シートにメッセージを出して開いたまま本文を残す", async () => {
  const fixture = threadWithAssistant("延ばせます");
  fixture.api.send.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await openThreadScreen(fixture);
  selectText("延ばせます", 0, 5);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  await act(async () => {});
  const dialog = screen.getByRole("dialog", { name: "返信" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "返信" }), {
    target: { value: "409 に揃えて。" },
  });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "送る" }));
  });
  expect({
    send: fixture.api.send.mock.calls.length,
    message: within(dialog).getByRole("alert").textContent,
    dialog: screen.queryByRole("dialog", { name: "返信" }) !== null,
    reply: replyBox().value,
  }).toEqual({
    send: 1,
    message: "Failed to fetch",
    dialog: true,
    reply: "409 に揃えて。",
  });
});

it("（US-081）スマホのスレッドの会話で返信の入力シートを閉じると、書いた本文は返信の入力欄に残る", async () => {
  const fixture = threadWithAssistant("延ばせます");
  await openThreadScreen(fixture);
  selectText("延ばせます", 0, 5);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  await act(async () => {});
  const dialog = screen.getByRole("dialog", { name: "返信" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "返信" }), {
    target: { value: "409 に揃えて。" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "閉じる" }));
  expect({
    dialog: screen.queryByRole("dialog", { name: "返信" }),
    reply: replyBox().value,
  }).toEqual({ dialog: null, reply: "409 に揃えて。" });
});

it("（US-081）スマホのスレッドの会話で空白だけを選んでも帯は出ず、メッセージも出ない", async () => {
  const text = "延ばせます 409 に揃えます";
  const fixture = threadWithAssistant(text);
  await openThreadScreen(fixture);
  selectText(text, 0, 5);
  expect((await screen.findByText(/^選んだ範囲/)).textContent).toBe("選んだ範囲: 延ばせます");
  selectText(text, 5, 6);
  await waitFor(() =>
    expect({
      band: screen.queryByText(/^選んだ範囲/),
      quote: screen.queryByRole("button", { name: "引用" }),
      notice: screen.queryByText("この行には引用を付けられません"),
      text: replyBox().value,
    }).toEqual({ band: null, quote: null, notice: null, text: "" }),
  );
});

it("（US-081）スマホのスレッドの会話で 20,000 文字を超える範囲を選んで「引用」を押すと、メッセージが出て入力シートは開かない", async () => {
  const long = "あ".repeat(20_001);
  const fixture = threadWithAssistant(long);
  await openThreadScreen(fixture);
  selectText(long, 0, long.length);
  const quote = await screen.findByRole("button", { name: "引用" });
  fireEvent.click(quote);
  await act(async () => {});
  expect({
    dialog: screen.queryByRole("dialog", { name: "返信" }),
    message: screen.getByText("選んだ範囲が長すぎます。20,000 文字以内で選んでください"),
    band: screen.getByText(/^選んだ範囲: /).textContent,
  }).toEqual({
    dialog: null,
    message: expect.any(HTMLElement),
    band: `選んだ範囲: ${long}`,
  });
});

it("（US-081）スマホのスレッドの会話で 20,000 文字の範囲は引用でき、本文の合計が 100,000 文字を超えるときはメッセージが出て入力シートは開かない", async () => {
  const exact = "あ".repeat(20_000);
  const accepted = threadWithAssistant(exact);
  await openThreadScreen(accepted);
  selectText(exact, 0, exact.length);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  await act(async () => {});
  const dialog = screen.getByRole("dialog", { name: "返信" });
  expect({
    quoted: within(dialog).getByText(exact).textContent,
    text: (within(dialog).getByRole("textbox", { name: "返信" }) as HTMLTextAreaElement).value,
  }).toEqual({ quoted: exact, text: "" });
  cleanup();
  document.getSelection()!.removeAllRanges();

  const draft = "い".repeat(99_995);
  const thread = {
    ...snapshot({ id: "t1", kind: "thread", title: "期限の質問" }),
    draft: { text: draft, images: [], updatedAt: 1, updatedBy: "other" },
  };
  const over = conversationFixture(thread, [assistantText(1, "延ばせます")]);
  const parent = snapshot({ title: "予約の会話" });
  over.api.get.mockImplementation(async (id: string) =>
    structuredClone(id === "c1" ? parent : thread),
  );
  await openThreadScreen(over);
  selectText("延ばせます", 0, 5);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  await act(async () => {});
  expect({
    dialog: screen.queryByRole("dialog", { name: "返信" }),
    text: replyBox().value,
    message: screen.getByText(
      "引用を入れると本文が 100,000 文字を超えます。書きかけを短くしてから引用してください",
    ),
    band: screen.getByText(/^選んだ範囲: /).textContent,
  }).toEqual({
    dialog: null,
    text: draft,
    message: expect.any(HTMLElement),
    band: "選んだ範囲: 延ばせます",
  });
});

it("（US-081）スマホのスレッドの会話で入力シートの本文と合わせて 100,000 文字を超えるときは送らない", async () => {
  const fixture = threadWithAssistant("延ばせます");
  await openThreadScreen(fixture);
  selectText("延ばせます", 0, 5);
  fireEvent.click(await screen.findByRole("button", { name: "引用" }));
  const dialog = screen.getByRole("dialog", { name: "返信" });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "返信" }), {
    target: { value: "い".repeat(99_992) },
  });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: "送る" }));
  });
  expect({
    send: fixture.api.send.mock.calls,
    message: within(dialog).getByRole("alert").textContent,
    dialog: screen.queryByRole("dialog", { name: "返信" }) !== null,
  }).toEqual({
    send: [],
    message: "引用を入れると本文が 100,000 文字を超えます。書きかけを短くしてから引用してください",
    dialog: true,
  });
});

it("（US-081）スマホのスレッドの会話の未読の先頭には「文字を長押しで選ぶと引用できます」と出す", async () => {
  const fixture = threadWithParent([questionItem("期限は延ばせますか?")], "延ばせますか?");
  await openThreadScreen(fixture);
  expect({
    hint: screen.getByText("文字を長押しで選ぶと引用できます").textContent,
    other: screen.queryByText("文字を長押しで選ぶと質問・指示を書けます"),
  }).toEqual({ hint: "文字を長押しで選ぶと引用できます", other: null });
});

describe("スマホの会話の古い記録の読み込み", () => {
  const turnEndEvent = (seq: number): Event => ({
    seq,
    createdAt: seq * 1000,
    type: "turn_end",
    payload: {
      subtype: "success",
      usage: {
        input_tokens: 0,
        output_tokens: 0,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      duration_ms: 0,
      permission_denials: 0,
    },
  });
  function paged(fixture: ReturnType<typeof conversationFixture>, all: Event[], pageSize = 2000) {
    const lastSeq = all.at(-1)?.seq ?? 0;
    fixture.api.events.mockImplementation(async (_id, range) => {
      if ("before" in range) {
        const older = all.filter((entry) => entry.seq < range.before);
        const page = older.slice(-pageSize);
        return { events: page, lastSeq, hasMore: older.length > page.length };
      }
      const newer = all.filter((entry) => entry.seq > range.after);
      const page = newer.slice(0, pageSize);
      return { events: page, lastSeq, hasMore: newer.length > page.length };
    });
  }

  it("2000 件を超える会話を開くと末尾だけを読み、先頭へスクロールすると古い記録を 1 ページずつ重ねずに足し、本文に出ない記録だけでも空の会話と扱わない", async () => {
    const all: Event[] = [
      userMessage(1, "最初の指示"),
      assistantText(2, "古い発言"),
      ...Array.from({ length: 2098 }, (_, index) => turnEndEvent(index + 3)),
    ];
    const fixture = conversationFixture(snapshot({ lastSeq: 2100, lastReadSeq: 2100 }), all);
    paged(fixture, all, 2000);
    const pagedImpl = fixture.api.events.getMockImplementation()!;
    let release = () => {};
    const pending = new Promise<void>((done) => {
      release = done;
    });
    let held = false;
    fixture.api.events.mockImplementation(async (id, range) => {
      if ("before" in range && range.before === 101 && !held) {
        held = true;
        await pending;
      }
      return pagedImpl(id, range);
    });

    await open(fixture);
    expect({
      placeholder: replyBox().placeholder,
      hint: screen.queryByText(firstInstructionHint) !== null,
      calls: fixture.api.events.mock.calls.map(([, range]) => range),
      oldShown: screen.queryByText("古い発言") !== null,
    }).toEqual({
      placeholder: "返事を書く",
      hint: false,
      calls: [{ before: 2101 }],
      oldShown: false,
    });

    const history = screen.getByRole("main");
    history.scrollTop = 0;
    fireEvent.scroll(history);
    fireEvent.scroll(history);
    expect(fixture.api.events.mock.calls.map(([, range]) => range)).toEqual([
      { before: 2101 },
      { before: 101 },
    ]);

    release();
    await waitFor(() => expect(screen.getByText("古い発言")).toBeTruthy());
    expect({
      first: screen.getByText("最初の指示").textContent,
      calls: fixture.api.events.mock.calls.map(([, range]) => range),
    }).toEqual({
      first: "最初の指示",
      calls: [{ before: 2101 }, { before: 101 }],
    });
  });

  it("古い記録の読み込みに失敗したら同じ文を出し、先頭にいるあいだは自動で再試行せず、スクロールし直すと再び読み込む", async () => {
    const all: Event[] = [
      userMessage(1, "古い指示"),
      assistantText(2, "古い応答"),
      assistantText(3, "新しい応答"),
      assistantText(4, "最後"),
    ];
    const fixture = conversationFixture(snapshot({ lastSeq: 4, lastReadSeq: 4 }), all);
    paged(fixture, all, 2);
    const pagedImpl = fixture.api.events.getMockImplementation()!;
    let fail = true;
    fixture.api.events.mockImplementation(async (id, range) => {
      if ("before" in range && range.before === 3 && fail) {
        fail = false;
        throw new ConversationApiError(500, "internal", "取得できませんでした");
      }
      return pagedImpl(id, range);
    });

    await open(fixture);
    expect(screen.getByText("新しい応答")).toBeTruthy();
    const history = screen.getByRole("main");
    history.scrollTop = 0;
    fireEvent.scroll(history);
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "前の記録を読み込めませんでした。もう一度読み込んでください",
      ),
    );

    fireEvent.scroll(history);
    await act(async () => {});
    expect(fixture.api.events.mock.calls.map(([, range]) => range)).toEqual([
      { before: 5 },
      { before: 3 },
    ]);

    history.scrollTop = 100;
    fireEvent.scroll(history);
    history.scrollTop = 0;
    fireEvent.scroll(history);
    await waitFor(() => expect(screen.getByText("古い応答")).toBeTruthy());
    expect({
      calls: fixture.api.events.mock.calls.map(([, range]) => range),
      first: screen.getByText("古い指示").textContent,
    }).toEqual({
      calls: [{ before: 5 }, { before: 3 }, { before: 3 }],
      first: "古い指示",
    });
  });

  it("古い記録が残るスレッドでは、最初の発言が読み込めるまで後ろの発言を最初の発言や見出しに使わない", async () => {
    const thread = snapshot({
      id: "t1",
      kind: "thread",
      title: "スレッドの題名",
      lastSeq: 4,
      lastReadSeq: 4,
    });
    const all: Event[] = [
      {
        seq: 1,
        createdAt: 1000,
        type: "user_message",
        payload: { text: "最初の質問", images: [], origin: "stock" },
      },
      assistantText(2, "古い応答"),
      {
        seq: 3,
        createdAt: 3000,
        type: "user_message",
        payload: { text: "後の質問", images: [], origin: "stock" },
      },
      assistantText(4, "新しい応答"),
    ];
    const fixture = conversationFixture(thread, all);
    const parent = snapshot({ title: "予約の会話" });
    fixture.api.get.mockImplementation(async (id: string) =>
      structuredClone(id === "c1" ? parent : thread),
    );
    fixture.stockApi.threads.mockResolvedValue([listedThread("t1", { stockId: "stock-t1" })]);
    paged(fixture, all, 2);

    await openThreadScreen(fixture);
    const head = await screen.findByRole("region", { name: "スレッドの見出し" });
    const before = {
      heading: within(head).getByText("スレッドの題名").textContent,
      later: screen.getByText("後の質問").textContent,
      firstMatches: screen.queryAllByText("最初の質問").length,
    };

    const history = screen.getByRole("main");
    history.scrollTop = 0;
    fireEvent.scroll(history);
    await waitFor(() => expect(within(head).getByText("最初の質問")).toBeTruthy());
    expect({
      before,
      heading: within(head).getByText("最初の質問").textContent,
      firstMatches: screen.queryAllByText("最初の質問").length,
      later: screen.getByText("後の質問").textContent,
    }).toEqual({
      before: { heading: "スレッドの題名", later: "後の質問", firstMatches: 0 },
      heading: "最初の質問",
      firstMatches: 1,
      later: "後の質問",
    });
  });

  it("2000 件を超える定期タスク発の会話では、最初の記録が読み込まれていなくても取得の注意の行を出す", async () => {
    const notice = "GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました";
    const all: Event[] = [
      {
        seq: 1,
        createdAt: 1000,
        type: "user_message",
        payload: { text: "定期タスクの指示", images: [], origin: "schedule" },
      },
      ...Array.from({ length: 2099 }, (_, index) => turnEndEvent(index + 2)),
    ];
    const fixture = conversationFixture(
      {
        ...snapshot({ lastSeq: 2100, lastReadSeq: 2100, firstEventOrigin: "schedule" }),
        worktreePreparation: {
          state: "ready",
          phase: null,
          startedAt: 1000,
          finishedAt: 2000,
          error: null,
          notice,
        },
      },
      all,
    );
    paged(fixture, all, 2000);

    await open(fixture);

    expect({
      notice: screen.getByText(notice).textContent,
      hasOlder: fixture.stores.get("c1")!.hasOlder,
    }).toEqual({ notice, hasOlder: true });
  });
});
