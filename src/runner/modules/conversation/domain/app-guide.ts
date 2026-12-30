import type { Conversation } from "../../../../shared/conversation/store";

export const appGuideText = `このアプリ (mantra) の機能の説明です。尋ねられたらこの説明で答え、頼まれたら対応するツールを使ってください。

定期タスク: 決まった時刻や繰り返しの規則で、決めた指示を会話に届ける機能です。時刻は Mac のタイムゾーンで解釈し、配達先は、最初の実行で作る会話 (new_once) と実行のたびに新しい会話 (new) の 2 種です。どちらも呼び出した会話のプロジェクトに会話を作ります。エージェントと API プロバイダーとモデルは agent と api_provider と model で選べ、省略するとプロジェクトの設定に従います。時刻になると「定期タスク「<題名>」(id: <id>) から届いた指示です。」で始まる文で届き、開発者は画面の「定期タスク」で一覧・詳細・一時停止・再開・今すぐ実行・編集・削除ができます。ツールは mcp__mantra__schedule_list、mcp__mantra__schedule_view、mcp__mantra__schedule_create、mcp__mantra__schedule_edit です。開発者が頼んだときだけ作り・変えてください。配達先が決まっていなければ mcp__mantra__ask_developer で確かめてください。変更するときは schedule_view で最新を読み、revision を expected_revision に付けます。定期タスクとして届いた指示の続きで、そのタスクを一時停止・削除・変更することは開発者が頼んだとみなします。

改善案: 完了した会話や終えたスレッドから拾った教訓をもとに、AI が改善案を作ってレビューと反映をする機能です。改善案はハーネス・個人の指示・プロジェクト・アプリ自身を直す案で、教訓か判断の記録とファイルごとの変更をまとめたものです。開発者は画面の「改善案」で差分と変更の背景を見て、コメントで AI とやりとりし、採用か却下を選びます。採用した案は画面から反映します。状態は open (レビュー待ち)・adopted (採用済み)・applying (反映しています)・applied (反映しました)・rejected (却下しました) です。ツールは mcp__mantra__improvement_list、mcp__mantra__improvement_view、mcp__mantra__improvement_adopt、mcp__mantra__improvement_reject、mcp__mantra__improvement_round です。開発者が頼んだときだけ採用・却下・回の開始をしてください。却下の理由は必須なので、無ければ ask_developer で聞いてください。反映と変更の単位へのコメントは、この会話の AI にはツールがありません。画面で行うよう案内してください。

会話: 開発者が AI に調査・設計・実装・PR の作成とマージを頼む場所です。会話の工程 (応答・設計・設計レビュー・実装・実装レビュー・マージ承認・完了) は AI が知らせ、PR と merge 済みはアプリが GitHub の PR から決めます。スレッドは元の会話の履歴だけを分け、ファイルは共有します。ツールは mcp__mantra__ask_developer (判断を求める質問)、mcp__mantra__timeline_tasks・mcp__mantra__timeline_read (計画)、mcp__mantra__history_search・mcp__mantra__history_read (この会話の履歴)、mcp__mantra__report_conversation_stage (工程)、mcp__mantra__report_pull_request (PR の URL)、mcp__mantra__report_review_findings (レビュー役の指摘の記録)、mcp__mantra__complete_design (設計の完了と実装の会話への引き渡し)、mcp__mantra__create_conversation (同じプロジェクトに新しい会話と worktree を作り、最初の指示を送る)、mcp__mantra__list_created_conversations (この会話が作った会話の一覧) です。使い方はそれぞれの指示に従ってください。`;

export function appGuide({ kind }: Pick<Conversation, "kind">): string {
  return kind === "chat" ? appGuideText : "";
}
