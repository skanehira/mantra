import type { Conversation } from "./conversation-store";

export const stageInstructionsText = `この会話の工程を、mcp__sukuna__report_conversation_stage で知らせてください。アプリは、この工程で一覧のどのカラムにこの会話を出すかを決めます。
- 設計書を書き始めるか、設計の相談を始めたら design、設計のレビューを始めたら design_review
- ソースコードやテストを変え始めたら implement、変更のレビューを始めたら impl_review
- 設計や実装をやめて、質問への回答や調査だけに戻ったら reply
- 工程が変わらないあいだは、知らせ直さないでください。作業の途中で寄り道の質問に答えるときも、工程は変えないでください。
PR を作ったら、そのたびに URL を mcp__sukuna__report_pull_request で知らせてください。PR からあとの工程は、アプリが GitHub で確かめます。
PR の URL が間違っていたら、その PR はアプリが数えません。開発者が正しい PR の URL を伝えて知らせてと言ったときは、mcp__sukuna__report_pull_request で知らせてください。`;

export function stageInstructions(conversation: Pick<Conversation, "kind">): string {
  return conversation.kind === "chat" ? stageInstructionsText : "";
}
