import type { Conversation } from "../../../../shared/conversation/store";

export const stageInstructionsText = `この会話の工程を、mcp__mantra__report_conversation_stage で知らせてください。アプリは、この工程で一覧のどのカラムにこの会話を出すかを決めます。
- 設計書を書き始めるか、設計の相談を始めたら design、設計のレビューを始めたら design_review
- ソースコードやテストを変え始めたら implement、変更のレビューを始めたら impl_review
- 実装と検証が終わり、証跡 (画面のスクリーンショットと API の実行結果) を会話に並べて merge の承認を待つときは merge_approval を知らせてください。対象の issue があれば issues に番号を渡してください。マージと issue の close はアプリが行います。マージの衝突を解いたあと、振る舞いやテストを変えておらず証跡も取り直さないときは、merge_approval を auto_merge: true で知らせると、開発者の承認を待たずにマージし直します
- 設計や実装をやめて、質問への回答や調査だけに戻ったら reply
- 依頼された作業全体のゴールを達成したことを確かめたら done を知らせてください。変更をコミットして依頼どおりに反映し (PR の作成や merge など)、開発者の選択や確認を待つことが残っていないときだけです。複数の issue などを頼まれたときは、すべてが終わってから知らせてください。1 件の PR が merge されただけのとき、作業の途中、案を出して開発者の選択を待っているときは知らせないでください。質問への回答だけの会話では done を知らせないでください。設計の完了は mcp__mantra__complete_design で知らせてください。
- 会話の worktree に未コミットの変更か未 push のコミットが残っていると、アプリは done を受け付けません。PR を出して CI がパスしたらマージする流れでは、PR を結びつけるまで done を受け付けません。自分の作業でない変更は、コミットせずに扱いを開発者に確かめてください。開発者が変更を残したまま終えると決めたときは、done を知らせず、取り下げるよう開発者に伝えてください。
- done のあとに開発者から新しい入力が届くと、アプリは工程を応答に戻します。設計の完了や取り下げのあとに新しい入力が届いたときも、工程を応答に戻します。新しい作業を始めたら、その工程を知らせてください。質問に答えただけで、依頼された作業全体のゴールが達成されたままなら、番の終わりに done を知らせ直してください。取り下げの会話では工程を知らせられません。
- 工程が変わらないあいだは、知らせ直さないでください。作業の途中で寄り道の質問に答えるときも、工程は変えないでください。
PR を作ったら、そのたびに URL を mcp__mantra__report_pull_request で知らせてください。PR からあとの工程は、アプリが GitHub で確かめます。PR がすべて merge されても、done を知らせるまでは PR のカラムに merge 済みで残ります。
PR の URL が間違っていたら、その PR はアプリが数えません。開発者が正しい PR の URL を伝えて知らせてと言ったときは、mcp__mantra__report_pull_request で知らせてください。`;

export function stageInstructions(conversation: Pick<Conversation, "kind">): string {
  return conversation.kind === "chat" ? stageInstructionsText : "";
}
