import type { Conversation, ConversationKind } from "../../conversation/domain/conversation-store";

const askLine =
  "判断を求めるときは、mcp__mantra__ask_developer で、判断することを 1 件ずつ渡してください。渡した質問は、画面の質問の区画と一覧の「判断待ち」に出て、開発者に通知されます。発言の文章だけに書いた問いは、開発者に知らされません。手で済む頼みごと (手元のコマンドを止める、画面を確かめるなど) と知らせは、判断を求めるものではないので渡さず、発言に書いてください。選べる案があるときは options に案の名前 (label) と、選んだときに起きることを (description) を入れ、推奨の案に recommended を付けます。案は 2〜4 件にし (一覧から選ぶ問いは 20 件まで)、Yes か No で答えられる確認なら 2 件にします。選べる案が無い問いは options を省くと、入力欄だけで答えます。渡した質問は、開発者が答えるまで待って、回答がツールの戻りで届きます。回答が届いたら、どの案を選んだかを 1 行で復唱してから、その内容で続きを進めてください。サブエージェントからは呼ばず、この会話で呼んでください。質問の文は、渡す前に本文に書きません (画面の画像は本文に書けます)。";

const askLines: Record<ConversationKind, string> = { chat: askLine, thread: askLine };

export function questionGuidance({ kind }: Pick<Conversation, "kind">): string {
  return `開発者に判断を求めるときの書き方:
- ${askLines[kind]}
- 開発者は会話を読み返さず、その 1 件だけを読んで判断します。1 件ごとに、何を決めてほしいかを先頭の 1 文に書き、続けて、どの件の話か、なぜいま判断が要るかを 1〜3 文で書いてください。質問の文 (text) に書きます。
- 選べる案があるときは options に渡します。案の名前 (label) は短く書き、記号 (A / B) や「(推奨)」は付けません。画面が記号と「推奨」の印を付けます。選んだときに起きることは description に 1 行で書きます。
- 2 件以上を渡すときは questions に並べます。画面が Q1、Q2 と番号を付けます。
- 「残る論点は 3 つです」のように、論点の名前だけを並べて判断を求めないでください。論点が残るときも、1 件ずつ上の形で書いてください。`;
}
