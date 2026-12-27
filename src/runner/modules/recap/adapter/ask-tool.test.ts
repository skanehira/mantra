import { expect, it, vi } from "vite-plus/test";
import { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { registerAskTool, type AskToolDependencies } from "./ask-tool";

const context = { conversationId: "c", projectId: "p" };
function askTool(deps: Partial<AskToolDependencies> = {}) {
  const ask = vi.fn<AskToolDependencies["ask"]>(
    deps.ask ??
      (async (_id, questions) => ({
        answers: Object.fromEntries(questions.map((_, index) => [String(index), "はい"])),
        images: {},
      })),
  );
  const registry = new AppToolRegistry();
  registerAskTool(registry, { ask });
  return { tool: registry.all("chat").find(({ name }) => name === "ask_developer")!, ask };
}

const validQuestion = {
  text: "コミットしてよいですか?",
  options: [
    { label: "はい", description: "コミットする", recommended: true },
    { label: "いいえ", description: "コミットしない" },
  ],
};

it("ask_developer は許可の確認なしで呼べる", () => {
  expect(askTool().tool.autoAllow).toBe(true);
});

it("ask_developer は会話とスレッドの両方に渡す", () => {
  const registry = new AppToolRegistry();
  registerAskTool(registry, { ask: vi.fn(async () => ({ answers: {}, images: {} })) });
  expect(registry.all("chat").map(({ name }) => name)).toContain("ask_developer");
  expect(registry.all("thread").map(({ name }) => name)).toContain("ask_developer");
});

it("ask_developer の説明は、選択肢と推奨と画像を構造で渡し、回答が届くまで待つよう求める", () => {
  expect(askTool().tool.description).toBe(
    "開発者に判断を求める質問を 1 件ずつ渡します。選べる案があるときは options に案の名前と、選んだときに起きることを入れ、推奨の案に recommended を付けます。画面の画像や動画は、質問全体なら質問の images に、選択肢の画面ならその選択肢の images に、パスか URL を入れて渡します。画像がない質問と選択肢には images を付けません。渡した質問は、画面の質問の区画と一覧の「判断待ち」に出て、開発者に通知されます。手で済む頼みごとと知らせは渡さず、発言に書いてください。回答が届くまで待ち、回答を読んでから続きを進めてください。サブエージェントからは呼ばず、この会話で呼んでください",
  );
});

it("ask_developer は質問と選択肢を question の記録の形で渡し、回答を Q: / A: の文にして返す", async () => {
  const { tool, ask } = askTool({
    ask: vi.fn(async () => ({
      answers: { "0": "はい: コミットする" },
      images: {},
    })),
  });

  expect(await tool.handler({ questions: [validQuestion] }, context)).toEqual({
    text: "開発者の回答:\nQ: コミットしてよいですか?\nA: はい: コミットする",
    isError: false,
  });
  expect(ask).toHaveBeenCalledWith("c", [
    {
      question: "コミットしてよいですか?",
      header: "",
      options: [
        { label: "はい", description: "コミットする", recommended: true },
        { label: "いいえ", description: "コミットしない" },
      ],
      multi_select: false,
    },
  ]);
});

it("ask_developer は質問全体と選択肢の画像の場所を question の記録に写し、空の配列は写さない", async () => {
  const { tool, ask } = askTool();

  await tool.handler(
    {
      questions: [
        {
          text: "問い",
          images: ["/tmp/a.png", "docs/b.png"],
          options: [
            { label: "A", images: ["~/c.png"] },
            { label: "B", images: [] },
          ],
        },
        { text: "画像なし", images: [] },
      ],
    },
    context,
  );

  expect(ask).toHaveBeenCalledWith("c", [
    {
      question: "問い",
      header: "",
      options: [
        { label: "A", description: "", images: ["~/c.png"] },
        { label: "B", description: "" },
      ],
      multi_select: false,
      images: ["/tmp/a.png", "docs/b.png"],
    },
    { question: "画像なし", header: "", options: [], multi_select: false },
  ]);
});

it("ask_developer は回答に画像があれば、質問ごとの答えの文の直後に画像の内容ブロックを並べる", async () => {
  const first = Buffer.from("first-image");
  const second = Buffer.from("second-image");
  const { tool } = askTool({
    ask: vi.fn(async () => ({
      answers: { "0": "はい: コミットする", "1": "(画像 1 枚)" },
      images: {
        "0": [{ mediaType: "image/png", data: first }],
        "1": [{ mediaType: "image/jpeg", data: second }],
      },
    })),
  });

  expect(
    await tool.handler(
      { questions: [{ text: "コミットしてよいですか?" }, { text: "画面はどうですか?" }] },
      context,
    ),
  ).toEqual({
    text: "開発者の回答:\nQ: コミットしてよいですか?\nA: はい: コミットする\n\nQ: 画面はどうですか?\nA: (画像 1 枚)",
    isError: false,
    content: [
      { type: "text", text: "開発者の回答:\nQ: コミットしてよいですか?\nA: はい: コミットする" },
      { type: "image", mediaType: "image/png", data: first },
      { type: "text", text: "\nQ: 画面はどうですか?\nA: (画像 1 枚)" },
      { type: "image", mediaType: "image/jpeg", data: second },
    ],
  });
});

it("ask_developer は答えていない質問に (開発者は答えなかった) を入れ、options を省いた質問は選択肢なしで渡す", async () => {
  const { tool, ask } = askTool({
    ask: vi.fn(async () => ({ answers: { "0": "自由記述の答え" }, images: {} })),
  });

  expect(
    await tool.handler(
      {
        questions: [
          { text: "期限は?", options: [{ label: "30 分" }], multi_select: true },
          { text: "理由は?" },
        ],
      },
      context,
    ),
  ).toEqual({
    text: "開発者の回答:\nQ: 期限は?\nA: 自由記述の答え\n\nQ: 理由は?\nA: (開発者は答えなかった)",
    isError: false,
  });
  expect(ask).toHaveBeenCalledWith("c", [
    {
      question: "期限は?",
      header: "",
      options: [{ label: "30 分", description: "" }],
      multi_select: true,
    },
    { question: "理由は?", header: "", options: [], multi_select: false },
  ]);
});

it("ask_developer は回答待ちの質問があるときや割り込みで解かれたときに、エラーの結果を返す", async () => {
  const waiting = askTool({
    ask: vi.fn(async () => {
      throw new Error("回答を待っている質問があります。答えてから渡し直してください");
    }),
  });
  expect(await waiting.tool.handler({ questions: [validQuestion] }, context)).toEqual({
    text: "回答を待っている質問があります。答えてから渡し直してください",
    isError: true,
  });

  const interrupted = askTool({
    ask: vi.fn(async () => {
      throw new Error("開発者が割り込んだ");
    }),
  });
  expect(await interrupted.tool.handler({ questions: [validQuestion] }, context)).toEqual({
    text: "開発者が割り込んだ",
    isError: true,
  });
});

it.each([
  ["20 問", Array.from({ length: 20 }, () => ({ text: "問い" }))],
  ["選択肢 1 件", [{ text: "問い", options: [{ label: "A" }] }]],
  [
    "選択肢 20 件",
    [{ text: "問い", options: Array.from({ length: 20 }, (_, i) => ({ label: `案${i}` })) }],
  ],
  ["label 100 字", [{ text: "問い", options: [{ label: "あ".repeat(100) }] }]],
  [
    "description 500 字",
    [{ text: "問い", options: [{ label: "A", description: "あ".repeat(500) }] }],
  ],
  ["text 2,000 字", [{ text: "あ".repeat(2000) }]],
  ["画像 20 枚", [{ text: "問い", images: Array.from({ length: 20 }, (_, i) => `/tmp/${i}.png`) }]],
  [
    "質問と選択肢の画像が合わせて 20 枚",
    [
      {
        text: "問い",
        images: ["/tmp/q.png"],
        options: [
          {
            label: "A",
            images: Array.from({ length: 19 }, (_, i) => `/tmp/${i}.png`),
          },
        ],
      },
    ],
  ],
  ["画像の場所 2,000 字", [{ text: "問い", images: [`/${"a".repeat(1999)}`] }]],
  [
    "options ありで multi_select を真",
    [{ text: "問い", options: [{ label: "A" }], multi_select: true }],
  ],
])("ask_developer は上限内の入力 (%s) を受け付ける", async (_, questions) => {
  const { tool } = askTool();

  expect(await tool.handler({ questions }, context)).toMatchObject({ isError: false });
});

it.each([
  ["0 問", []],
  ["21 問", Array.from({ length: 21 }, () => ({ text: "問い" }))],
  ["選択肢 0 件", [{ text: "問い", options: [] }]],
  [
    "選択肢 21 件",
    [{ text: "問い", options: Array.from({ length: 21 }, (_, i) => ({ label: `案${i}` })) }],
  ],
  ["label 101 字", [{ text: "問い", options: [{ label: "あ".repeat(101) }] }]],
  [
    "description 501 字",
    [{ text: "問い", options: [{ label: "A", description: "あ".repeat(501) }] }],
  ],
  ["text 0 字", [{ text: "" }]],
  ["text 2,001 字", [{ text: "あ".repeat(2001) }]],
  ["画像 21 枚", [{ text: "問い", images: Array.from({ length: 21 }, (_, i) => `/tmp/${i}.png`) }]],
  [
    "質問と選択肢の画像が合わせて 21 枚",
    [
      {
        text: "問い",
        images: ["/tmp/q.png"],
        options: [
          {
            label: "A",
            images: Array.from({ length: 20 }, (_, i) => `/tmp/${i}.png`),
          },
        ],
      },
    ],
  ],
  ["画像の場所 0 字", [{ text: "問い", images: [""] }]],
  ["画像の場所 2,001 字", [{ text: "問い", images: [`/${"a".repeat(2000)}`] }]],
  ["画像の場所に改行", [{ text: "問い", images: ["/tmp/a\nb.png"] }]],
  [
    "選択肢の画像の場所に改行",
    [{ text: "問い", options: [{ label: "A", images: ["/tmp/a\nb.png"] }] }],
  ],
  [
    "recommended が 2 件",
    [
      {
        text: "問い",
        options: [
          { label: "A", recommended: true },
          { label: "B", recommended: true },
        ],
      },
    ],
  ],
  ["options 無しで multi_select を真", [{ text: "問い", multi_select: true }]],
  ["label に改行", [{ text: "問い", options: [{ label: "A\nB" }] }]],
  [
    "description に改行",
    [{ text: "問い", options: [{ label: "A", description: "一行目\n二行目" }] }],
  ],
])(
  "ask_developer は上限外の入力と不正な組み合わせ (%s) を断り、質問を記録しない",
  async (_, questions) => {
    const { tool, ask } = askTool();

    const result = await tool.handler({ questions }, context);

    expect({ isError: result.isError, called: ask.mock.calls }).toEqual({
      isError: true,
      called: [],
    });
    expect(result.text.length).toBeGreaterThan(0);
  },
);

it("ask_developer は questions の外に余分なキーがある呼び出しを断り、質問を記録しない", async () => {
  const { tool, ask } = askTool();

  expect(await tool.handler({ questions: [{ text: "問い" }], extra: true }, context)).toEqual({
    text: "questions のほかに余分な項目があります。questions だけを渡してください。",
    isError: true,
  });
  expect(ask).not.toHaveBeenCalled();
});
