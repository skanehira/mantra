import type { Conversation, ConversationKind } from "../../conversation/domain/conversation-store";

const reportNeedsHuman =
  "判断を求めるときは、mcp__sukuna__report_needs_human の questions に、判断することを 1 件ずつ入れてください。入れると issue が停止中になり、開発者の判断を待ちます。手で済む頼みごとと知らせは入れず、発言に書いてください。選択肢を options に入れたときは、同じ案を text に書かないでください。";

const askLines: Record<ConversationKind, string> = {
  chat: "判断を求めるときは、mcp__sukuna__ask_developer で、判断することを 1 件ずつ渡してください。渡した 1 件ずつが、一覧の「判断待ち」に出て、開発者に通知されます。発言の文章だけに書いた問いは、開発者に知らされません。手で済む頼みごと (手元のコマンドを止める、画面を確かめるなど) と知らせは、判断を求めるものではないので渡さず、発言に書いてください。渡した文は会話の本文にもそのまま出るので、同じ文を発言にも書かないでください。質問への回答や報告は先に発言に書き、mcp__sukuna__ask_developer は番の最後に呼んでください。呼んだあとは、質問の中身や回答を繰り返さず、「判断を待ちます」の 1 文だけを書いて番を終えてください。渡したかどうかは、自分が呼んだ mcp__sukuna__ask_developer の tool_use を見て判断し、前に渡した質問を本文や説明で言い直さないでください。",
  triage: reportNeedsHuman,
  design: reportNeedsHuman,
  impl: reportNeedsHuman,
  thread: "判断を求めるときは、発言に書いてください。開発者はこのスレッドを開いて読みます。",
};

export function questionGuidance({ kind }: Pick<Conversation, "kind">): string {
  return `開発者に判断を求めるときの書き方:
- ${askLines[kind]}
- 開発者は会話を読み返さず、その 1 件だけを読んで判断します。1 件ごとに、何を決めてほしいかを先頭の 1 文に書いてください。続けて、どの件の話か、なぜいま判断が要るかを 1〜3 文で書いてください。
- 選べる案があるときは、案を箇条書きにし、頭に A、B、C の記号を付けてください。推奨の案は先頭に置いて「(推奨)」と書き、案ごとに選んだときに起きることを 1 行で添えてください。Yes か No で答えられる確認なら、案の箇条書きは要りません。
- 2 件以上を渡すときは、件の先頭に Q1、Q2 と番号を付けてください。開発者は「Q1: A」の形で答えます。
- 1 件は空の行をはさまずにひとまとまりで書き、件と件のあいだに空の行を入れてください。
- 「残る論点は 3 つです」のように、論点の名前だけを並べて判断を求めないでください。論点が残るときも、1 件ずつ上の形で書いてください。`;
}
