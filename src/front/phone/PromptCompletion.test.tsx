import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConversationApiError } from "../lib/conversation/api";
import { deferred } from "../deferred.test-support";
import type { Commands, FileList } from "../lib/conversation/types";
import type { ServerMessage } from "../../shared/ws";
import { appServices, openPhone } from "./app.test-support";
import { createHistoryNavigation } from "./routes";
import {
  assistantText,
  conversationFixture,
  memoryWindow,
  snapshot,
  userMessage,
} from "./phone.test-support";

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => cleanup());

const field = (name = "返事") => screen.getByRole("textbox", { name }) as HTMLTextAreaElement;
const button = (name: string) => screen.getByRole("button", { name });
const skills = (name: string): Commands => ({
  loading: false,
  commands: [{ name, description: "設計を書く\n手順" }],
});

async function write(input: HTMLTextAreaElement, value: string, cursor = value.length) {
  await act(async () => {
    input.focus();
    fireEvent.change(input, { target: { value, selectionStart: cursor, selectionEnd: cursor } });
  });
}

it("（US-081）スレッドの返信でファイルを選ぶと、後ろの文と画像を残して空白の後にカーソルを移し、送らず書きかけを保存する", async () => {
  const data = snapshot({ id: "t1", kind: "thread", parentConversationId: "c1" });
  data.draft = { text: "", images: ["img"], updatedAt: 1, updatedBy: "pc" };
  const fixture = conversationFixture(data, [userMessage(1, "質問")]);
  fixture.api.files.mockResolvedValue({ files: ["src/a.ts"], truncated: true });
  const { services } = appServices("/conversations/c1?thread=t1", {}, fixture);
  await openPhone(services);
  const reply = field();
  await write(reply, "見て。@sr 続き\n次", 6);
  expect(screen.getByText("ファイルが多いため、先頭の 20,000 件から探しています")).toBeTruthy();

  fireEvent.click(button("src/a.ts"));
  await act(async () => fixture.clock.advance(500));

  expect({
    destination: fixture.api.files.mock.calls,
    text: reply.value,
    caret: [reply.selectionStart, reply.selectionEnd],
    focused: document.activeElement === reply,
    saved: fixture.api.saveDraft.mock.calls.map(([id, body]) => [id, body.text, body.images]),
    sent: fixture.api.send.mock.calls,
  }).toEqual({
    destination: [["t1"]],
    text: "見て。@src/a.ts 続き\n次",
    caret: [13, 13],
    focused: true,
    saved: [["t1", "見て。@src/a.ts 続き\n次", ["img"]]],
    sent: [],
  });
});

it("（US-081）会話でディレクトリを選ぶとその中の候補に替わり、空白を含むディレクトリを選ぶと引用符と空白で補完を終える", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  conversation.api.directory.mockImplementation(async (_id, path) => ({
    entries: [{ name: path === "./" ? "src" : "My Docs", directory: true }],
    status: "listed",
    truncated: false,
  }));
  await openPhone(services);
  const reply = field();
  await write(reply, "@./\n続き", 3);

  await act(async () => fireEvent.click(button("./src/")));
  expect(reply.value).toBe("@./src/\n続き");
  fireEvent.click(button("./src/My Docs/"));

  expect(reply.value).toBe('@"./src/My Docs/" \n続き');
  expect(screen.queryByLabelText("補完の候補")).toBeNull();
  expect(conversation.api.directory.mock.calls).toEqual([
    ["c1", "./"],
    ["c1", "./src/"],
  ]);
});

it("（US-081）日本語の変換中と範囲の選択中は候補を隠し、読み込み中に閉じた語は応答が届いてもカーソルを動かすまで開かない", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  const files = deferred<FileList>();
  conversation.api.files.mockReturnValue(files.promise);
  conversation.api.commands.mockResolvedValue(skills("dev-spec"));
  await openPhone(services);
  const reply = field();
  await write(reply, "/dev");
  expect(button("/dev-spec").textContent).toBe("/dev-spec設計を書く");

  fireEvent.compositionStart(reply);
  expect(screen.queryByLabelText("補完の候補")).toBeNull();
  fireEvent.compositionEnd(reply);
  expect(button("/dev-spec")).toBeTruthy();
  reply.setSelectionRange(1, 3);
  fireEvent.select(reply);
  expect(screen.queryByLabelText("補完の候補")).toBeNull();

  await write(reply, "@src");
  expect(screen.getByText("ファイルを読み込んでいます…")).toBeTruthy();
  fireEvent.click(button("候補を閉じる"));
  await act(async () => files.resolve({ files: ["src/a.ts"], truncated: false }));
  expect(screen.queryByLabelText("補完の候補")).toBeNull();
  expect([reply.value, reply.selectionStart, reply.selectionEnd]).toEqual(["@src", 4, 4]);
  reply.setSelectionRange(3, 3);
  fireEvent.select(reply);
  expect(button("src/a.ts")).toBeTruthy();
});

it("（US-081）ファイルの取得に失敗したら理由を残し、手で入力を続けると再試行して該当しない語では何も出さない", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  const commands = deferred<Commands>();
  conversation.api.commands.mockReturnValue(commands.promise);
  conversation.api.files
    .mockRejectedValueOnce(new Error("接続切れ"))
    .mockResolvedValue({ files: ["src/a.ts"], truncated: false });
  await openPhone(services);
  const reply = field();
  await write(reply, "@");
  await act(async () => commands.resolve(skills("spec")));
  expect(screen.getByText("ファイルの一覧を読み込めませんでした: 接続切れ")).toBeTruthy();

  await write(reply, "@z");
  expect(conversation.api.files.mock.calls).toEqual([["c1"], ["c1"]]);
  expect(screen.queryByLabelText("補完の候補")).toBeNull();
  await write(reply, "@s");
  expect(button("src/a.ts")).toBeTruthy();
});

it("会話でスキルを押してから指を離すまでに語が変わった場合と、スクロールした場合には選ばず、タップなら続きを書ける", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  conversation.api.commands.mockResolvedValue(skills("dev"));
  await openPhone(services);
  const reply = field();
  await write(reply, "/d");
  fireEvent.pointerDown(button("/dev"));
  await write(reply, "/de");
  fireEvent.click(button("/dev"));
  expect(reply.value).toBe("/de");
  const row = button("/dev");
  fireEvent.pointerDown(row);
  fireEvent.pointerCancel(row);
  fireEvent.click(row);
  expect(reply.value).toBe("/de");

  fireEvent.pointerDown(row);
  fireEvent.click(row);
  expect(reply.value).toBe("/dev ");
  expect(document.activeElement).toBe(reply);
});

it("（US-081）会話のプロバイダーの変更が先に届くと、遅れて届いた旧一覧を捨て、再接続時は新しい一覧を待つ", async () => {
  const data = snapshot({ providerRevision: 0 });
  const fixture = conversationFixture(data);
  const { services } = appServices("/conversations/c1", {}, fixture);
  const old = deferred<Commands>();
  const next = deferred<Commands>();
  fixture.api.commands
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(skills("new"))
    .mockReturnValue(next.promise);
  await openPhone(services);
  await write(field(), "/");
  data.conversation = { ...data.conversation, provider: "codex", providerRevision: 1 };
  await act(async () => fixture.stores.get("c1")!.refresh());
  await act(async () => old.resolve(skills("old")));
  expect(
    within(screen.getByLabelText("補完の候補"))
      .getAllByRole("button")
      .map((row) => row.textContent),
  ).toEqual(["×", "/new設計を書く"]);

  await act(async () => {
    fixture.setConnected(false);
    fixture.setConnected(true);
  });
  expect(screen.getByText("スキルを読み込んでいます…")).toBeTruthy();
  await act(async () => next.resolve(skills("current")));
  fireEvent.click(button("/current"));
  expect(field().value).toBe("/current ");
});

function stockFile() {
  const files = {
    list: async () => ({ files: ["order.ts"], truncated: false, changed: [] }),
    content: vi.fn(async () => ({
      kind: "text" as const,
      path: "order.ts",
      content: "在庫",
      size: 6,
    })),
  };
  return appServices("/conversations/c2/file?path=order.ts", { files: () => files });
}

async function askAboutStock() {
  const range = document.createRange();
  range.selectNodeContents(screen.getByText("在庫").firstChild!);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const ask = await screen.findByRole("button", { name: "質問" });
  await act(async () => fireEvent.click(ask));
}

it("（US-081）ファイルから質問を書くときは送り先のスキルを使い、切り替えと再接続の後に取り直しても引用を保ち、ストックするまで保存しない", async () => {
  const { services, conversation } = stockFile();
  let receive: (message?: ServerMessage) => void = () => {};
  services.conversations.stock.watch = (_id, listener) => {
    receive = listener;
    return () => {};
  };
  const next = deferred<Commands>();
  conversation.api.commands
    .mockResolvedValueOnce(skills("before"))
    .mockResolvedValueOnce(skills("after"))
    .mockReturnValue(next.promise);
  await openPhone(services);
  await askAboutStock();
  const question = field("質問");
  await write(question, "/");
  const previous = button("/before");
  fireEvent.pointerDown(previous);
  await act(async () =>
    receive({
      topic: "conversation:c2",
      seq: 1,
      type: "event",
      payload: {
        conversation_id: "c2",
        created_at: 1,
        seq: 1,
        sdk_uuid: null,
        type: "provider_changed",
        payload: { from: "claude", to: "codex" },
      },
    }),
  );
  fireEvent.click(button("/after"));
  expect(question.value).toBe("/");
  await act(async () => receive());
  expect(screen.getByText("スキルを読み込んでいます…")).toBeTruthy();
  await act(async () => next.resolve(skills("current")));
  fireEvent.click(button("/current"));
  expect(question.value).toBe("/current ");
  expect(conversation.api.commands.mock.calls).toEqual([["c2"], ["c2"], ["c2"]]);
  expect(conversation.stockApi.add.mock.calls).toEqual([]);
  await act(async () => fireEvent.click(button("ストックする")));
  expect(conversation.stockApi.add.mock.calls).toEqual([
    [
      "c2",
      {
        kind: "question",
        text: "/current ",
        quote: {
          kind: "file",
          mode: "char",
          text: "在庫",
          path: "order.ts",
          start: { line: 1, col: 0 },
          end: { line: 1, col: 2 },
        },
      },
    ],
  ]);
});

it("（US-081）指示を直す欄は会話とは別にファイルを読み、選んだパスはストックするまで保存しない", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  await conversation.stockApi.add("c1", {
    kind: "instruction",
    text: "ここを直して",
    quote: {
      kind: "file",
      mode: "line",
      path: "order.ts",
      text: "在庫",
      start: { line: 1, col: 0 },
      end: { line: 1, col: 2 },
    },
  });
  conversation.api.files
    .mockResolvedValueOnce({ files: ["before.ts"], truncated: false })
    .mockResolvedValue({ files: ["after.ts"], truncated: false });
  await openPhone(services);
  await write(field(), "@");
  expect(button("before.ts")).toBeTruthy();
  fireEvent.click(button("この会話"));
  fireEvent.click(button("ストック (1 件)"));
  await act(async () => fireEvent.click(button("直す")));
  const instruction = field("指示");
  await write(instruction, "ここを直して。@a");

  fireEvent.click(button("after.ts"));

  expect(instruction.value).toBe("ここを直して。@after.ts ");
  expect(conversation.stockApi.edit.mock.calls).toEqual([]);
  expect(field().value).toBe("@");
  expect(conversation.api.files.mock.calls).toEqual([["c1"], ["c1"]]);
  await act(async () => fireEvent.click(button("ストックする")));
  expect(conversation.stockApi.edit.mock.calls).toEqual([["stock-1", "ここを直して。@after.ts "]]);
});

it("スキルが該当しない語のまま切り替えの記録が届くと、同じ語で新しい一覧を絞り直す", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  conversation.api.commands
    .mockResolvedValueOnce(skills("before"))
    .mockResolvedValue(skills("after"));
  await openPhone(services);
  await write(field(), "/af");
  expect(screen.queryByLabelText("補完の候補")).toBeNull();

  await act(async () =>
    conversation.stores.get("c1")!.receiveEvent({
      seq: 2,
      type: "provider_changed",
      createdAt: 2000,
      payload: { from: "claude", to: "codex" },
    }),
  );

  fireEvent.click(button("/after"));
  expect(field().value).toBe("/after ");
});

it("先行する記録が未着でも切り替え通知で旧スキルを捨て、詳細や記録の到着で新一覧を取り消さない", async () => {
  const data = snapshot({ providerRevision: 0 });
  const fixture = conversationFixture(data, [userMessage(1, "開始")]);
  const { services } = appServices("/conversations/c1", {}, fixture);
  const old = deferred<Commands>();
  const next = deferred<Commands>();
  fixture.api.commands.mockReturnValueOnce(old.promise).mockReturnValue(next.promise);
  await openPhone(services);
  const store = fixture.stores.get("c1")!;
  const details = deferred<typeof data>();
  fixture.api.get.mockReturnValue(details.promise);
  await write(field(), "/");
  await act(async () => {
    store.receive({
      topic: "conversation:c1",
      seq: 3,
      type: "event",
      payload: {
        conversation_id: "c1",
        created_at: 3000,
        seq: 3,
        sdk_uuid: null,
        type: "provider_changed",
        payload: { from: "claude", to: "codex" },
      },
    });
    old.resolve(skills("old"));
  });
  expect(screen.getByText("スキルを読み込んでいます…")).toBeTruthy();
  expect(store.expectedProviderRevision).toBe(0);

  await act(async () => {
    store.receiveEvent(userMessage(2, "次の指示"));
    details.resolve(snapshot({ provider: "codex", providerRevision: 3 }));
    next.resolve(skills("new"));
  });
  fireEvent.click(button("/new"));
  expect(field().value).toBe("/new ");
  expect(fixture.api.commands.mock.calls).toEqual([["c1"], ["c1"]]);
});

it("設定で切り替えを保存すると会話の再取得中も「足す」から新しいスキルだけを選べる", async () => {
  const data = snapshot({ providerRevision: 0 });
  const fixture = conversationFixture(data);
  const { services } = appServices("/conversations/c1", {}, fixture);
  fixture.api.commands.mockResolvedValueOnce(skills("old")).mockResolvedValue(skills("new"));
  await openPhone(services);
  const store = fixture.stores.get("c1")!;
  const details = deferred<typeof data>();
  fixture.api.get.mockReturnValue(details.promise);
  let saving: Promise<void>;
  await act(async () => {
    saving = store.switchProvider("codex", 0);
  });
  fireEvent.click(button("足す"));
  fireEvent.click(button("スキル"));
  fireEvent.click(button("/new"));
  expect(field().value).toBe("/new ");
  expect(store.expectedProviderRevision).toBe(0);
  await act(async () => {
    details.resolve(snapshot({ provider: "codex", providerRevision: 1 }));
    await saving;
  });
  expect(fixture.api.commands.mock.calls).toEqual([["c1"], ["c1"]]);
});

async function savingQuestion(data = snapshot()) {
  const fixture = conversationFixture(data, [assistantText(1, "在庫")]);
  const browser = memoryWindow("/conversations/c1");
  const { services } = appServices(
    "/conversations/c1",
    { navigation: createHistoryNavigation(browser) },
    fixture,
  );
  fixture.api.commands.mockResolvedValue(skills("dev"));
  const saved = deferred<void>();
  const add = fixture.stockApi.add.getMockImplementation()!;
  fixture.stockApi.add.mockImplementationOnce(async (...args) => {
    await saved.promise;
    return add(...args);
  });
  await openPhone(services);
  await askAboutStock();
  await write(field("質問"), "/de");
  fireEvent.click(button("ストックする"));
  return { saved, stockApi: fixture.stockApi, add, clock: fixture.clock, browser };
}

it("閉じた質問の履歴へ進んでも文と引用を復元せず、保存失敗を知らせて返事を補完できる", async () => {
  const { saved, browser } = await savingQuestion();
  fireEvent.click(button("閉じる"));
  act(() => browser.history.go(1));
  await act(async () => saved.reject(new Error("質問を保存できません")));
  await write(field(), "/d");

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  fireEvent.click(button("/dev"));
  expect(field().value).toBe("/dev ");
});

it("ストックの保存中に補完すると文と引用を残し、再保存では作った項目を更新する", async () => {
  const { saved, stockApi } = await savingQuestion();
  fireEvent.click(button("/dev"));
  await act(async () => saved.resolve());
  expect(field("質問").value).toBe("/dev ");
  expect(within(screen.getByRole("dialog")).getByText("在庫")).toBeTruthy();
  expect(stockApi.edit.mock.calls).toEqual([]);

  await act(async () => fireEvent.click(button("ストックする")));
  expect(stockApi.add).toHaveBeenCalledTimes(1);
  expect(stockApi.edit.mock.calls).toEqual([["stock-1", "/dev "]]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("質問の保存に失敗するとシート内に理由が出て、保存中に補完した文と引用で再試行できる", async () => {
  const { saved, stockApi } = await savingQuestion();
  fireEvent.click(button("/dev"));
  await act(async () => saved.reject(new Error("質問を保存できません")));

  const sheet = within(screen.getByRole("dialog", { name: "質問" }));
  expect(sheet.getByRole("alert").textContent).toBe("質問を保存できません");
  expect(sheet.getByText("在庫")).toBeVisible();
  expect(field("質問").value).toBe("/dev ");
  await act(async () => fireEvent.click(button("ストックする")));
  const quote = {
    kind: "conversation",
    mode: "char",
    text: "在庫",
    start: { seq: 1, line: 0, col: 0 },
    end: { seq: 1, line: 0, col: 2 },
  };
  expect(stockApi.add.mock.calls).toEqual([
    ["c1", { kind: "question", text: "/de", quote }],
    ["c1", { kind: "question", text: "/dev ", quote }],
  ]);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("閉じた質問の失敗は別の指示を閉じてから会話に3秒出し、指示には空欄の理由だけを出す", async () => {
  const { saved, stockApi, clock } = await savingQuestion();
  fireEvent.click(button("閉じる"));
  await act(async () => fireEvent.click(button("指示")));
  await act(async () => fireEvent.click(button("ストックする")));
  await act(async () => saved.reject(new Error("質問を保存できません")));

  const dialog = screen.getByRole("dialog", { name: "指示" });
  expect(within(dialog).getByRole("alert").textContent).toBe(
    "内容が空です。書いてからストックしてください",
  );
  expect(screen.queryByText("質問を保存できません")).toBeNull();
  act(() => clock.advance(3000));
  expect(stockApi.add).toHaveBeenCalledTimes(1);
  await write(field("指示"), "直してください");
  expect(within(dialog).queryByRole("alert")).toBeNull();

  fireEvent.click(button("閉じる"));
  act(() => clock.advance(2999));
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  act(() => clock.advance(1));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("閉じた質問と指示の失敗は届いた順に3秒ずつ出し、途中で別のシートを開いた時間は数えない", async () => {
  const { saved, stockApi, clock } = await savingQuestion();
  fireEvent.click(button("閉じる"));
  const instruction = deferred<never>();
  stockApi.add.mockReturnValueOnce(instruction.promise);
  await act(async () => fireEvent.click(button("指示")));
  await write(field("指示"), "追記");
  fireEvent.click(button("ストックする"));
  fireEvent.click(button("閉じる"));
  await act(async () => fireEvent.click(button("質問")));
  await write(field("質問"), "入荷予定は？");

  await act(async () => instruction.reject(new Error("指示を保存できません")));
  await act(async () => saved.reject(new Error("質問を保存できません")));
  act(() => clock.advance(6000));
  expect(field("質問")).toHaveValue("入荷予定は？");
  expect(screen.queryByRole("alert")).toBeNull();
  fireEvent.click(button("閉じる"));
  expect(screen.getByRole("alert").textContent).toBe("指示を保存できません");

  act(() => clock.advance(1000));
  fireEvent.click(button("この会話"));
  act(() => clock.advance(3000));
  fireEvent.click(button("閉じる"));
  act(() => clock.advance(1999));
  expect(screen.getByRole("alert").textContent).toBe("指示を保存できません");
  act(() => clock.advance(1));
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  act(() => clock.advance(2999));
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  act(() => clock.advance(1));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("画像を見ているときに届いた質問の失敗は、ビューアを閉じなくても3秒間読める", async () => {
  const data = snapshot();
  data.draft = { text: "", images: ["img"], updatedAt: 1, updatedBy: "pc" };
  const { saved, clock } = await savingQuestion(data);
  fireEvent.click(button("閉じる"));
  fireEvent.click(button("添えた画像 1"));
  await act(async () => saved.reject(new Error("質問を保存できません")));

  expect(screen.getByRole("dialog", { name: "画像のビューア" })).toBeVisible();
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  act(() => clock.advance(2999));
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  act(() => clock.advance(1));
  expect(screen.queryByRole("alert")).toBeNull();
});

async function closedFileQuestion() {
  const { services, conversation } = stockFile();
  const saved = deferred<never>();
  conversation.stockApi.add.mockReturnValue(saved.promise);
  await openPhone(services);
  await askAboutStock();
  await write(field("質問"), "残数は？");
  fireEvent.click(button("ストックする"));
  fireEvent.click(button("閉じる"));
  return { saved, services, conversation };
}

it("ファイルの再読み込みに失敗しても、閉じた質問と指示の失敗を順に出し、読み直せたら案内だけを消す", async () => {
  const { saved, services, conversation } = await closedFileQuestion();
  const instruction = deferred<never>();
  conversation.stockApi.add.mockReturnValueOnce(instruction.promise);
  await act(async () => fireEvent.click(button("指示")));
  await write(field("指示"), "追加して");
  fireEvent.click(button("ストックする"));
  fireEvent.click(button("閉じる"));

  const content = vi.mocked(services.files("conversations").content);
  content.mockRejectedValueOnce(new Error("通信が切れました"));
  window.dispatchEvent(new Event("online"));
  await waitFor(() => expect(content).toHaveBeenCalledTimes(2));
  await act(async () => saved.reject(new Error("質問を保存できません")));
  await act(async () => instruction.reject(new Error("指示を保存できません")));

  expect(screen.getByText("在庫")).toBeVisible();
  expect(screen.getByText("再読み込みに失敗しました。前の内容を表示しています")).toBeVisible();
  act(() => conversation.clock.advance(2999));
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  act(() => conversation.clock.advance(1));
  expect(screen.getByRole("alert").textContent).toBe("指示を保存できません");
  window.dispatchEvent(new Event("online"));
  await waitFor(() =>
    expect(screen.queryByText("再読み込みに失敗しました。前の内容を表示しています")).toBeNull(),
  );
  expect(screen.getByRole("alert").textContent).toBe("指示を保存できません");
});

const invalidPath = new ConversationApiError(
  400,
  "invalid_input",
  "ディレクトリは開けません。ファイルツリーで開いてください",
);

it("読み込み中に別のファイルを開いて戻ると、最初のファイルの取得失敗を表示する", async () => {
  const { services } = stockFile();
  const pending = deferred<never>();
  vi.mocked(services.files("conversations").content)
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ kind: "text", path: "other.ts", content: "別の内容", size: 12 });
  await openPhone(services);

  await act(async () => services.navigation.open("/conversations/c2/file?path=other.ts"));
  expect(screen.getByText("別の内容")).toBeVisible();
  await act(async () => services.navigation.back());
  await act(async () => pending.reject(new Error("order.ts を読めません")));

  expect(screen.getByText("order.ts を読めません")).toBeVisible();
  expect(button("再読み込み")).toBeVisible();
});

it("初めからファイルを開けないパスでは、サーバーの返した理由を示す", async () => {
  const { services } = stockFile();
  vi.mocked(services.files("conversations").content).mockRejectedValueOnce(invalidPath);
  await openPhone(services);

  expect(
    screen.getByText("ディレクトリは開けません。ファイルツリーで開いてください"),
  ).toBeVisible();
  expect(button("一覧へ戻る")).toBeVisible();
});

it.each([
  {
    missing: "ファイルがディレクトリに替わった",
    error: invalidPath,
    message: "開いた対象が見つかりません。一覧から選び直してください",
  },
  {
    missing: "ファイルが消えた",
    error: new ConversationApiError(404, "not_found", "ファイルがありません: order.ts"),
    message: "開いた対象が見つかりません。一覧から選び直してください",
  },
  {
    missing: "作業ディレクトリが消えた",
    error: new ConversationApiError(409, "conflict", "作業ディレクトリがありません"),
    message: "作業ディレクトリがありません",
  },
])(
  "$missing 場合は質問を閉じ、同じパスに戻っても引用や保存失敗を出さない",
  async ({ error, message }) => {
    const { saved, services } = await closedFileQuestion();
    await act(async () => fireEvent.click(button("質問")));
    await write(field("質問"), "納期は？");
    vi.mocked(services.files("conversations").content).mockRejectedValueOnce(error);
    window.dispatchEvent(new Event("online"));
    expect(await screen.findByText(message)).toBeVisible();
    await act(async () => saved.reject(new Error("質問を保存できません")));
    await act(async () => fireEvent.click(button("再読み込み")));

    expect(screen.getByText("在庫")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "質問" })).toBeNull();
  },
);

it("ファイルで閉じた質問の失敗は画面を再表示したときに出し、別の会話に移ったら消す", async () => {
  const { saved, services, conversation } = await closedFileQuestion();
  act(() => conversation.setVisible(false));
  await act(async () => saved.reject(new Error("質問を保存できません")));
  act(() => conversation.clock.advance(3000));
  act(() => conversation.setVisible(true));
  expect(screen.getByRole("alert").textContent).toBe("質問を保存できません");
  await act(async () => services.navigation.open("/conversations/c1"));
  expect(field()).toBeVisible();
  expect(screen.queryByText("質問を保存できません")).toBeNull();
});

it("ファイルの質問を保存中に別の会話へ移っても遅れた失敗を移動先には出さない", async () => {
  const { saved, services, conversation } = await closedFileQuestion();
  await act(async () => services.navigation.open("/conversations/c1"));
  await act(async () => saved.reject(new Error("質問を保存できません")));

  expect(conversation.stockApi.add).toHaveBeenCalledTimes(1);
  expect(field()).toBeVisible();
  expect(screen.queryByText("質問を保存できません")).toBeNull();
});

it("閉じた質問の保存が完了しても、後から開いた指示は保存中のまま引用が残る", async () => {
  const { saved, stockApi, add } = await savingQuestion();
  fireEvent.click(button("閉じる"));
  const next = deferred<void>();
  stockApi.add.mockImplementationOnce(async (...args) => {
    await next.promise;
    return add(...args);
  });
  await act(async () => fireEvent.click(button("指示")));
  await write(field("指示"), "追記");
  fireEvent.click(button("ストックする"));
  await act(async () => saved.resolve());

  expect(button("ストックする")).toBeDisabled();
  expect(field("指示").value).toBe("追記");
  expect(within(screen.getByRole("dialog")).getByText("在庫")).toBeTruthy();
  await act(async () => next.resolve());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("「×」で閉じた後に変換を取り消して同じ語に戻っても開かず、編集や入り直しで候補を出す", async () => {
  const { services, conversation } = appServices("/conversations/c1");
  conversation.api.commands.mockResolvedValue(skills("dev"));
  await openPhone(services);
  const reply = field();
  await write(reply, "/d");
  fireEvent.click(button("候補を閉じる"));
  fireEvent.compositionStart(reply);
  await write(reply, "/dあ");
  await write(reply, "/d");
  fireEvent.compositionEnd(reply);
  expect(screen.queryByLabelText("補完の候補")).toBeNull();

  await write(reply, "/de");
  expect(button("/dev")).toBeTruthy();
  fireEvent.click(button("候補を閉じる"));
  act(() => {
    reply.blur();
    reply.focus();
  });
  fireEvent.click(button("/dev"));
  expect(reply.value).toBe("/dev ");
});
