import { z } from "zod";
import { askDeveloperInput } from "../../../../shared/recap/tool-questions";
import type { AppToolRegistry } from "../../conversation/usecase/app-tool-registry";

const accepted = {
  text: "開発者に渡しました。答えは、この会話への発言で届きます。質問の中身や回答を繰り返さず、「判断を待ちます」の 1 文だけを書いて番を終えてください",
  isError: false,
};
const refused = {
  text: "questions には 1〜20 件の質問を入れ、text は 1〜2,000 字にしてください。",
  isError: true,
};
const schema = z.strictObject(askDeveloperInput);

export function registerAskTool(registry: AppToolRegistry): void {
  registry.register(
    {
      name: "ask_developer",
      description:
        "開発者に判断を求める質問を 1 件ずつ渡します。渡した質問は、一覧の判断待ちに出て、開発者に通知されます。手で済む頼みごとと知らせは渡さず、発言に書いてください。質問への回答や報告を発言に書き終えてから、番の最後に呼んでください。サブエージェントからは呼ばず、この会話で呼んでください",
      input: askDeveloperInput,
      alwaysLoad: true,
      autoAllow: true,
      handler: async (value) => (schema.safeParse(value).success ? accepted : refused),
    },
    ["chat"],
  );
}
