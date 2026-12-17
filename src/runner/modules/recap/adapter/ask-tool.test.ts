import { expect, it } from "vite-plus/test";
import { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";
import { registerAskTool } from "./ask-tool";

const context = { conversationId: "c", projectId: "p", issueId: null };
function askTool() {
  const registry = new AppToolRegistry();
  registerAskTool(registry);
  return { tool: registry.all("chat").find(({ name }) => name === "ask_developer")! };
}

it("ask_developer は許可の確認なしで呼べる", () => {
  expect(askTool().tool.autoAllow).toBe(true);
});

it("ask_developer の説明は、回答や報告を書き終えてから番の最後に呼ぶよう求める", () => {
  expect(askTool().tool.description).toBe(
    "開発者に判断を求める質問を 1 件ずつ渡します。渡した質問は、一覧の判断待ちに出て、開発者に通知されます。手で済む頼みごとと知らせは渡さず、発言に書いてください。質問への回答や報告を発言に書き終えてから、番の最後に呼んでください。サブエージェントからは呼ばず、この会話で呼んでください",
  );
});

it("ask_developer に質問を渡すと、答えは会話への発言で届くと返し、1 文だけ書いて番を終えるよう求める", async () => {
  const { tool } = askTool();

  expect(await tool.handler({ questions: [{ text: "コミットしてよいですか?" }] }, context)).toEqual(
    {
      text: "開発者に渡しました。答えは、この会話への発言で届きます。質問の中身や回答を繰り返さず、「判断を待ちます」の 1 文だけを書いて番を終えてください",
      isError: false,
    },
  );
});

it("ask_developer は入力のスキーマに合わない呼び出しを断る", async () => {
  const { tool } = askTool();

  expect(await tool.handler({ questions: [] }, context)).toEqual({
    text: "questions には 1〜20 件の質問を入れ、text は 1〜2,000 字にしてください。",
    isError: true,
  });
});

it("ask_developer は questions と text の外に余計なキーがあっても受け取り、理由を捨てずに返す", async () => {
  const { tool } = askTool();

  expect(
    await tool.handler(
      { questions: [{ q: "Q4", text: "コミットしてよいですか?" }], extra: true },
      context,
    ),
  ).toEqual({
    text: "開発者に渡しました。答えは、この会話への発言で届きます。質問の中身や回答を繰り返さず、「判断を待ちます」の 1 文だけを書いて番を終えてください",
    isError: false,
  });
  expect(await tool.handler({ questions: [{ q: "Q4", text: "" }] }, context)).toEqual({
    text: "questions には 1〜20 件の質問を入れ、text は 1〜2,000 字にしてください。",
    isError: true,
  });
});
