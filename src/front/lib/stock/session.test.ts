import { expect, it, vi } from "vite-plus/test";
import { BufferController } from "../../buffer/controller";
import { deferred } from "../../deferred.test-support";
import { ConversationApiError } from "../conversation/api";
import { staleAgentMessage } from "../../../shared/conversation/agent-switch";
import {
  expiredStockSendMessage,
  unresolvedStockSendMessage,
  type StockItem,
} from "../../../shared/stock";
import type { StockApi } from "./api";
import { StockSession, type StockUpload } from "./session";

const quote = {
  kind: "file",
  mode: "line",
  text: "first",
  path: "a.ts",
  start: { line: 1, col: 0 },
  end: { line: 1, col: 5 },
} as const;
const saved: StockItem = {
  id: "stock-1",
  conversationId: "c",
  images: [],
  kind: "instruction",
  text: "次を直す",
  quote,
  state: "stocked",
  stale: false,
  sentAt: null,
  sentSeq: null,
  thread: null,
};
const api = (): StockApi => {
  let items: StockItem[] = [];
  return {
    list: vi.fn(async () => items),
    threads: vi.fn(async () => []),
    add: vi.fn(async () => {
      items = [saved];
      return saved;
    }),
    edit: vi.fn(async () => saved),
    cancel: vi.fn(async () => ({ ...saved, state: "cancelled" as const })),
    restore: vi.fn(async () => saved),
    send: vi.fn(async () => ({ instructions: { count: 0, delivery: null }, questions: [] })),
    propose: vi.fn(async () => null),
    close: vi.fn(async () => ({ id: "t", closedAt: 1 })),
    finish: vi.fn(async () => ({ item: saved, thread: { id: "t", closedAt: 1 } })),
  };
};

it("入力中に›を出し、送信後は選んだ本文と引用を保存して!に切り替える", async () => {
  const controller = new BufferController();
  const port = api();
  const stock = new StockSession("c", port, controller, () => "click");
  stock.compose("instruction", "会話", quote);
  expect(controller.snapshot().prompt?.quote).toEqual(["first"]);
  expect(stock.snapshot().draft?.quote).toEqual(quote);
  controller.setPromptDraft("次を直す");
  expect(await controller.submitPrompt("次を直す")).toBe(true);
  expect(port.add).toHaveBeenCalledWith("c", { kind: "instruction", text: "次を直す", quote });
  expect(stock.snapshot().draft).toBeUndefined();
  expect(stock.snapshot().items).toEqual([saved]);
  expect(controller.snapshot().notice).toBeNull();
});

it("入力を閉じると書いた質問を捨てて印を消す", () => {
  const controller = new BufferController();
  const port = api();
  const stock = new StockSession("c", port, controller, () => "click");
  stock.compose("question", "会話", quote);
  controller.closePrompt("質問の書きかけ");
  expect(controller.snapshot().notice).toBeNull();
  expect(stock.snapshot().draft).toBeUndefined();
  expect(port.add).not.toHaveBeenCalled();
});

it("空とAPIの失敗では入力欄と選んだ箇所を残す", async () => {
  const controller = new BufferController();
  const port = api();
  vi.mocked(port.add).mockRejectedValue(new Error("この指示はすでに送っています"));
  const stock = new StockSession("c", port, controller, () => "click");
  stock.compose("instruction", "会話", quote);
  expect(await controller.submitPrompt(" ")).toBe(false);
  expect(controller.snapshot().notice).toEqual({
    kind: "error",
    message: "内容が空です。書いてからストックしてください",
  });
  expect(await controller.submitPrompt("別のタブも編集中")).toBe(false);
  expect(controller.snapshot().notice).toEqual({
    kind: "error",
    message: "この指示はすでに送っています",
  });
  expect(stock.snapshot().draft?.quote).toEqual(quote);
  expect(controller.snapshot().prompt?.label).toBe("指示");
});

it("質問と指示を送ると、結果は会話に出るのでメッセージを出さない", async () => {
  const controller = new BufferController();
  const port = api();
  vi.mocked(port.send).mockResolvedValue({
    questions: [{ ok: true, stockId: "question", threadId: "thread" }],
    instructions: { count: 2, delivery: "queued" },
  });
  const stock = new StockSession("c", port, controller, () => "click");
  await stock.send("all");
  expect(port.send).toHaveBeenCalledWith("c", {
    kinds: "all",
    clientRequestId: expect.any(String),
  });
  expect(controller.snapshot().notice).toBeNull();
});

it("スレッドを始められなかった質問を残し、サーバーの理由を知らせる", async () => {
  const controller = new BufferController();
  const port = api();
  const question: StockItem = { ...saved, kind: "question", text: "期限は何分ですか" };
  vi.mocked(port.list).mockResolvedValue([question]);
  vi.mocked(port.send).mockResolvedValue({
    questions: [
      {
        ok: false,
        stockId: question.id,
        error: { code: "no_session", message: "会話の応答がありません" },
      },
    ],
    instructions: { count: 0, delivery: null },
  });
  const stock = new StockSession("c", port, controller, () => "click");
  await stock.send("questions");
  expect(port.send).toHaveBeenCalledWith("c", {
    kinds: "questions",
    clientRequestId: expect.any(String),
  });
  expect(stock.snapshot().items).toEqual([question]);
  expect(controller.snapshot().notice).toEqual({
    kind: "error",
    message:
      "質問 1 件はスレッドを始められませんでした。ストックに残しています: 会話の応答がありません",
  });
});

it("取り消した件を戻すと、メッセージは出さない", async () => {
  const controller = new BufferController();
  const port = api();
  const stock = new StockSession("c", port, controller, () => "click");
  await stock.restore(saved.id);
  expect({
    restored: vi.mocked(port.restore).mock.calls,
    notice: controller.snapshot().notice,
  }).toEqual({ restored: [[saved.id]], notice: null });
});

it("ストック送信の通信が途切れたら同じ要求で照合し、古い送り先を拒否されたら新しい送り先を表示する", async () => {
  const controller = new BufferController();
  const port = api();
  vi.mocked(port.send)
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockRejectedValueOnce(new ConversationApiError(409, "conflict", staleAgentMessage));
  let current = { agent: "claude" as "claude" | "codex", agentRevision: 0 };
  let sequence = 0;
  const stock = new StockSession("c", port, controller, () => `click-${++sequence}`, undefined, {
    current: () => current,
    sync: async () => {
      current = { agent: "codex", agentRevision: 10 };
    },
  });
  await expect(stock.send("all")).rejects.toThrow("Failed to fetch");
  await expect(stock.send("all")).rejects.toThrow("現在の送り先は Codex です。");
  const [first, retry] = vi.mocked(port.send).mock.calls;
  expect(first).toEqual([
    "c",
    { kinds: "all", clientRequestId: "click-1", expectedAgentRevision: 0 },
  ]);
  expect(retry).toEqual(first);
  expect(vi.mocked(port.send).mock.calls).toHaveLength(2);
  await stock.send("all");
  expect(vi.mocked(port.send).mock.lastCall?.[1]).toEqual({
    kinds: "all",
    clientRequestId: "click-2",
    expectedAgentRevision: 10,
  });
});

it("受付結果の期限切れは一覧を読み直し、次の操作で新しい要求を発行する", async () => {
  const controller = new BufferController();
  const port = api();
  let sequence = 0;
  const stock = new StockSession("c", port, controller, () => `click-${++sequence}`);
  vi.mocked(port.send).mockRejectedValueOnce(
    new ConversationApiError(500, "internal", expiredStockSendMessage),
  );
  await expect(stock.send("all")).rejects.toThrow(expiredStockSendMessage);
  expect(port.list).toHaveBeenCalledExactlyOnceWith("c");
  expect(port.send).toHaveBeenCalledTimes(1);

  await stock.send("all");
  expect(vi.mocked(port.send).mock.calls).toEqual([
    ["c", { kinds: "all", clientRequestId: "click-1" }],
    ["c", { kinds: "all", clientRequestId: "click-2" }],
  ]);
});

it("期限切れの一覧を読み直せない間は別の種類も送らず、読み直した一覧から選び直せる", async () => {
  const port = api();
  const item = { ...saved, id: "next", kind: "question" as const };
  vi.mocked(port.list)
    .mockResolvedValueOnce([saved])
    .mockRejectedValue(new Error("一覧が読めない"));
  let sequence = 0;
  let agentRevision = 0;
  const stock = new StockSession(
    "c",
    port,
    new BufferController(),
    () => `click-${++sequence}`,
    undefined,
    {
      current: () => ({ agent: "claude", agentRevision }),
      sync: () => undefined,
    },
  );
  await stock.load("stock");
  vi.mocked(port.send)
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockRejectedValueOnce(new ConversationApiError(500, "internal", expiredStockSendMessage));
  await expect(stock.send("all")).rejects.toThrow("Failed to fetch");
  agentRevision = 4;
  await expect(stock.send("all")).rejects.toThrow(expiredStockSendMessage);
  await expect(stock.send("questions")).rejects.toThrow(expiredStockSendMessage);
  expect(stock.snapshot().items).toEqual([saved]);
  const original = { kinds: "all", clientRequestId: "click-1", expectedAgentRevision: 0 };
  expect(vi.mocked(port.send).mock.calls).toEqual([
    ["c", original],
    ["c", original],
  ]);

  vi.mocked(port.list).mockResolvedValue([item]);
  await expect(stock.send("questions")).rejects.toThrow(expiredStockSendMessage);
  expect(stock.snapshot().items).toEqual([item]);
  expect(port.send).toHaveBeenCalledTimes(2);
  await stock.send("questions");
  expect(port.send).toHaveBeenLastCalledWith("c", {
    kinds: "questions",
    clientRequestId: "click-2",
    expectedAgentRevision: 4,
  });
});

it("期限切れ後の古い読み直しが成功しても、新しい読み直しの失敗を上書きしない", async () => {
  const port = api();
  let showOldItems!: (items: StockItem[]) => void;
  const originalRead = new Promise<StockItem[]>((resolve) => {
    showOldItems = resolve;
  });
  vi.mocked(port.list)
    .mockResolvedValueOnce([saved])
    .mockReturnValueOnce(originalRead)
    .mockRejectedValue(new Error("一覧が読めない"));
  vi.mocked(port.send).mockRejectedValueOnce(
    new ConversationApiError(500, "internal", expiredStockSendMessage),
  );
  const stock = new StockSession("c", port, new BufferController(), () => "click");
  await stock.load("stock");
  const expired = expect(stock.send("all")).rejects.toThrow(expiredStockSendMessage);
  await vi.waitFor(() => expect(port.list).toHaveBeenCalledTimes(2));
  await stock.load("stock");
  showOldItems([]);
  await expired;
  await expect(stock.send("instructions")).rejects.toThrow(expiredStockSendMessage);
  expect(stock.snapshot().items).toEqual([saved]);
  expect(port.send).toHaveBeenCalledTimes(1);
});

it.each([
  { kind: "all", message: expiredStockSendMessage, firstSucceeded: true },
  { kind: "questions", message: expiredStockSendMessage, firstSucceeded: false },
  { kind: "instructions", message: unresolvedStockSendMessage, firstSucceeded: true },
  { kind: "questions", message: unresolvedStockSendMessage, firstSucceeded: false },
] as const)(
  "受付結果の読み直しが必要なら、$kind の次の操作を新しい一覧まで待つ（先発成功 $firstSucceeded、$message）",
  async ({ kind, message, firstSucceeded }) => {
    const port = api();
    let sequence = 0;
    const stock = new StockSession("c", port, new BufferController(), () => `click-${++sequence}`);
    vi.mocked(port.list)
      .mockResolvedValueOnce([saved])
      .mockRejectedValue(new Error("一覧が読めない"));
    await stock.load("stock");
    let finishFirst!: () => void;
    vi.mocked(port.send).mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finishFirst = () =>
            firstSucceeded
              ? resolve({ instructions: { count: 1, delivery: "delivered" }, questions: [] })
              : reject(new TypeError("Failed to fetch"));
        }),
    );
    let finishRetry!: () => void;
    vi.mocked(port.send).mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          finishRetry = () => reject(new ConversationApiError(500, "internal", message));
        }),
    );
    const first = stock.send("all");
    const original = firstSucceeded ? first : expect(first).rejects.toThrow("Failed to fetch");
    const retry = expect(stock.send("all")).rejects.toThrow(message);
    finishFirst();
    await original;
    finishRetry();
    await retry;

    await expect(stock.send(kind)).rejects.toThrow(message);
    expect(stock.snapshot().items).toEqual([saved]);
    expect(port.send).toHaveBeenCalledTimes(2);
    expect(vi.mocked(port.send).mock.calls[1]).toEqual(vi.mocked(port.send).mock.calls[0]);

    vi.mocked(port.list).mockResolvedValue([]);
    await expect(stock.send(kind)).rejects.toThrow(message);
    await stock.send(kind);
    expect(port.send).toHaveBeenLastCalledWith("c", { kinds: kind, clientRequestId: "click-2" });
  },
);

it("照合できなかった操作を同じ種類でやり直すときは、新しい件が表示されても元の受付を照合する", async () => {
  const port = api();
  let sequence = 0;
  const stock = new StockSession("c", port, new BufferController(), () => `click-${++sequence}`);
  vi.mocked(port.list)
    .mockResolvedValueOnce([saved])
    .mockResolvedValue([saved, { ...saved, id: "added" }]);
  vi.mocked(port.send).mockRejectedValueOnce(
    new ConversationApiError(500, "internal", unresolvedStockSendMessage),
  );
  await stock.load("stock");

  await expect(stock.send("instructions")).rejects.toThrow(unresolvedStockSendMessage);
  expect(stock.snapshot().items.map(({ id }) => id)).toEqual([saved.id, "added"]);
  await stock.send("instructions");

  expect(vi.mocked(port.send).mock.calls[1]).toEqual(vi.mocked(port.send).mock.calls[0]);
});

it("画像を貼ると上げているあいだ「読み込み中」の縮小を出し、上げ終えると番号付きの縮小に替える", async () => {
  const controller = new BufferController();
  const port = api();
  let finish!: (value: { image: { id: string } }) => void;
  const upload = vi.fn(
    () =>
      new Promise<{ image: { id: string } }>((resolve) => {
        finish = resolve;
      }),
  );
  const stock = new StockSession(
    "c",
    port,
    controller,
    () => "click",
    undefined,
    undefined,
    undefined,
    upload,
  );
  stock.compose("question", "会話", quote);
  controller.snapshot().prompt!.paste!([new File(["a"], "a.png", { type: "image/png" })]);
  expect(controller.snapshot().prompt?.pastedImages).toEqual([
    { id: "upload:1", url: "", loading: true },
  ]);
  expect(controller.snapshot().prompt?.images).toBe(1);
  finish({ image: { id: "img-1" } });
  await vi.waitFor(() =>
    expect(controller.snapshot().prompt?.pastedImages).toEqual([
      { id: "img-1", url: "/api/conversations/c/images/img-1" },
    ]),
  );
  expect(upload).toHaveBeenCalledExactlyOnceWith(expect.any(File));
});

function pendingImage() {
  const controller = new BufferController();
  const port = api();
  const first = deferred<{ image: { id: string } }>();
  const second = deferred<{ image: { id: string } }>();
  const upload = vi
    .fn<StockUpload>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const stock = new StockSession(
    "c",
    port,
    controller,
    () => "click",
    undefined,
    undefined,
    undefined,
    upload,
  );
  const paste = () =>
    controller.snapshot().prompt!.paste!([new File(["a"], "a.png", { type: "image/png" })]);
  stock.compose("question", "会話", quote);
  paste();
  return { controller, port, stock, first, second, paste };
}

it("新規の欄を開いたまま引用を選び直すと、書いた文と読み込み中の画像を新しい引用と種別で保存できる", async () => {
  const { controller, port, stock, first } = pendingImage();
  controller.setPromptDraft("確認した結果");
  const next = { ...quote, text: "second" };
  stock.compose("instruction", "会話", next);
  expect([controller.promptText(), controller.snapshot().prompt?.pastedImages]).toEqual([
    "確認した結果",
    [{ id: "upload:1", url: "", loading: true }],
  ]);
  first.resolve({ image: { id: "img-1" } });
  await first.promise;
  expect(controller.snapshot().prompt?.pastedImages).toEqual([
    { id: "img-1", url: "/api/conversations/c/images/img-1" },
  ]);
  await controller.submitPrompt(controller.promptText());
  expect(port.add).toHaveBeenCalledExactlyOnceWith("c", {
    kind: "instruction",
    text: "確認した結果",
    quote: next,
    images: ["img-1"],
  });
});

it("画像の読み込みを待って保存する間に別の引用を開いても、保存する文と画像は次の欄と混ざらない", async () => {
  const { controller, stock, first, port } = pendingImage();
  controller.setPromptDraft("最初の質問");
  const saving = controller.submitPrompt(controller.promptText());
  stock.compose("instruction", "会話", { ...quote, text: "second" });
  expect([controller.promptText(), controller.snapshot().prompt?.pastedImages]).toEqual(["", []]);
  controller.setPromptDraft("次の指示");
  first.resolve({ image: { id: "img-1" } });
  await saving;
  expect(port.add).toHaveBeenCalledExactlyOnceWith("c", {
    kind: "question",
    text: "最初の質問",
    quote,
    images: ["img-1"],
  });
  expect([controller.promptText(), controller.snapshot().prompt?.pastedImages]).toEqual([
    "次の指示",
    [],
  ]);
});

it("一時端末の操作中に別の引用を開こうとしても、元の引用と画像の送り先を変えない", async () => {
  const { controller, stock, first } = pendingImage();
  const shell = { focus: vi.fn(), discard: vi.fn() };
  const unregister = controller.registerPromptShell(shell);
  stock.compose("instruction", "会話", { ...quote, text: "second" });
  first.resolve({ image: { id: "img-1" } });
  await first.promise;
  expect(shell.focus).toHaveBeenCalledOnce();
  expect([stock.snapshot().draft?.quote, controller.snapshot().prompt?.pastedImages]).toEqual([
    quote,
    [{ id: "img-1", url: "/api/conversations/c/images/img-1" }],
  ]);
  unregister();
});

it("画像だけの書きかけを開き直して連続で決定しても、読み込みを待って新しい引用と種別で一度だけ保存する", async () => {
  const { controller, port, stock, first } = pendingImage();
  controller.closePrompt("");
  const next = { ...quote, text: "second" };
  stock.compose("instruction", "会話", next);
  expect(controller.snapshot().prompt?.pastedImages).toEqual([
    { id: "upload:1", url: "", loading: true },
  ]);
  const save = controller.submitPrompt("");
  const repeat = controller.submitPrompt("");
  expect(port.add).not.toHaveBeenCalled();
  first.resolve({ image: { id: "img-1" } });
  await Promise.all([save, repeat]);
  expect(port.add).toHaveBeenCalledExactlyOnceWith("c", {
    kind: "instruction",
    text: "",
    quote: next,
    images: ["img-1"],
  });
  stock.compose("question", "会話", quote);
  expect(controller.snapshot().prompt?.pastedImages).toEqual([]);
});

it("別の会話の欄で届いた画像は表示を上書きせず、元の会話の書きかけに残る", async () => {
  const { controller, port, stock, first } = pendingImage();
  controller.closePrompt("結果");
  const other = new StockSession("b", port, controller, () => "click");
  other.compose("instruction", "別の会話", quote);
  first.resolve({ image: { id: "img-a" } });
  await first.promise;
  expect(controller.snapshot().prompt?.pastedImages).toEqual([]);
  controller.closePrompt();
  stock.compose("question", "会話", quote);
  expect(controller.snapshot().prompt?.pastedImages).toEqual([
    { id: "img-a", url: "/api/conversations/c/images/img-a" },
  ]);
});

it("編集の欄を開いている間に新規の画像の読み込みが失敗したら、新規の欄に戻ったときに知らせる", async () => {
  const { controller, stock, first } = pendingImage();
  controller.closePrompt("結果");
  stock.compose("instruction", "会話", quote, { ...saved, images: ["edit"] });
  first.reject(new Error("画像を保存できません"));
  await first.promise.catch(() => {});
  expect([controller.snapshot().prompt?.pastedImages, controller.snapshot().notice]).toEqual([
    [{ id: "edit", url: "/api/conversations/c/images/edit" }],
    null,
  ]);
  controller.closePrompt();
  stock.compose("question", "会話", quote);
  expect([controller.snapshot().prompt?.pastedImages, controller.snapshot().notice]).toEqual([
    [],
    { kind: "error", message: "画像を保存できません" },
  ]);
});

it("開き直して追加した画像は、先に貼って外した画像の完了で入れ替わらない", async () => {
  const { controller, port, stock, first, second, paste } = pendingImage();
  controller.closePrompt("結果");
  stock.compose("question", "会話", quote);
  paste();
  controller.snapshot().prompt!.removeImage!("upload:1");
  first.resolve({ image: { id: "removed" } });
  second.resolve({ image: { id: "kept" } });
  await controller.submitPrompt("結果");
  expect(port.add).toHaveBeenCalledExactlyOnceWith("c", {
    kind: "question",
    text: "結果",
    quote,
    images: ["kept"],
  });
});

it.each([
  {
    name: "形式が対象外の画像",
    files: [new File(["a"], "a.bmp", { type: "image/bmp" })],
    accepted: 0,
    notice: { kind: "error", message: "画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです" },
  },
  {
    name: "5 MB を超える画像",
    files: [new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" })],
    accepted: 0,
    notice: { kind: "error", message: "画像は PNG・JPEG・GIF・WebP、1 枚 5 MB までです" },
  },
  {
    name: "21 枚目の画像",
    files: Array.from(
      { length: 21 },
      (_, index) => new File(["a"], `${index}.png`, { type: "image/png" }),
    ),
    accepted: 20,
    notice: { kind: "error", message: "画像は 1 件に 20 枚までです" },
  },
])(
  "$name を貼ると上限までを受け付け、超えた分は上げずに知らせる",
  async ({ files, accepted, notice }) => {
    const controller = new BufferController();
    const port = api();
    const upload = vi.fn(async () => ({ image: { id: `img-${upload.mock.calls.length}` } }));
    const stock = new StockSession(
      "c",
      port,
      controller,
      () => "click",
      undefined,
      undefined,
      undefined,
      upload,
    );
    stock.compose("question", "会話", quote);
    controller.snapshot().prompt!.paste!(files);
    await vi.waitFor(() => expect(controller.snapshot().prompt?.images).toBe(accepted));
    expect({
      uploaded: upload.mock.calls.length,
      notice: controller.snapshot().notice,
    }).toEqual({ uploaded: accepted, notice });
  },
);

it("画像が見つからずに送らなかった件があると、件数を添えて画像を添え直すよう知らせる", async () => {
  const controller = new BufferController();
  const port = api();
  vi.mocked(port.send).mockResolvedValue({
    instructions: { count: 0, delivery: null },
    questions: [
      {
        stockId: "q1",
        ok: false,
        error: {
          code: "missing_image",
          message:
            "画像が見つからないため、質問を送れませんでした。画像を添付し直して、もう一度送ってください",
        },
      },
    ],
    failedInstructions: [
      {
        stockId: "i1",
        error: {
          code: "missing_image",
          message:
            "画像が見つからないため、指示を送れませんでした。画像を添付し直して、もう一度送ってください",
        },
      },
    ],
  });
  const stock = new StockSession("c", port, controller, () => "click");
  await stock.send("all");
  expect(controller.snapshot().notice).toEqual({
    kind: "error",
    message:
      "画像が見つからないため、質問 1 件・指示 1 件を送れませんでした。画像を添付し直して、もう一度送ってください",
  });
});
