# AI が新しい会話を作る

- 種別: 機能設計書
- 対象 UC: UC-002 (docs/design/USECASES.md)
- 読み手: 新しい会話を作るツールと、元の会話のリンクを実装し、検査する人

## 何を作るか

会話の AI が、同じプロジェクトに新しい会話と worktree を作り、最初の指示を送って作業を始めさせる機能である。

**使う人**: 複数の issue などの作業を、会話ごとに分けて AI に進めさせたい開発者。

**流れ**:

1. 会話で、複数の issue を会話ごとに分けて作業するよう AI に頼む
2. AI が、issue ごとに新しい会話と worktree を作り、最初の指示を送る
3. 新しい会話の AI は、指示を受けてすぐ作業を始める
4. 元の会話の、AI が作った番の末尾に、作った会話へのリンクが並ぶ。リンクを選ぶと同じタブでその会話を開ける
5. 作った会話は一覧とツリーに普通の会話として並び、独立して完了・取り下げにしたり、続きを送って応答に戻したりできる

**主な決まり**:

- AI は、呼び出した会話と同じプロジェクトに、呼び出し 1 回につき 1 つの会話を作る (BR-154)
- 新しい会話は、新しい worktree と新しいセッションで始め、元の会話の履歴、計画、未送信の内容、変更を引き継がない (BR-154)
- 新しい会話の題名と最初の指示は AI が呼び出しで指定し、最初の指示は「mantra」の札で表示する
- 元の会話の、AI が作った番の末尾に、作った会話を開くリンクを出す。作った会話から元の会話へは戻らない
- 同じ会話からは、同じ題名の会話を 1 つだけ作る

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| AI が新しい会話を作るツール | 契約 | 状態機械: 呼び出しごとに結果を返し、会話の実行の状態は実行の土台が扱う |
| 会話と worktree の作成と配達 | シーケンス、不変条件 | 状態機械: Git と DB の処理の順と、依頼と会話の対応を守る。独立した進捗の状態は持たない |
| 同じ題名の依頼の結果 | デシジョンテーブル | 状態機械: 既存の記録と入力の内容から決まり、移り変わらない |
| 元の会話から作った会話へのリンク | なし | 状態機械: 記録された対応から表示する相手と位置を求めるだけで、状態を持たない。デシジョンテーブル: 条件の組み合わせが無い |

## 入出力と振る舞い

### この機能の前提

- AI に渡すツールの共通の決まり (入力の検査、`alwaysLoad`、会話 ID の取得) は `features/conversation.md`「AI に渡すツール」に従う
- 新しい会話と worktree の作成、照合、失敗のときの片付け、最初の指示の配達は、`features/design-implementation.md`「作成と配達の順」「二重作成と失敗を防ぐ」と同じ手順と規則を使う。定期タスクの配達で新しい会話を作るときも、同じユースケースを使う (`features/scheduled-tasks.md`「新しい会話の作成と最初の指示の配達」)。本書では、違う点と、この機能だけの決まりを書く
- worktree の置き場所、名前、起点は `features/worktree-terminal.md`「作る場所と名前」に従う
- 会話の記録の種類と `origin` は `features/runtime.md`「会話の記録の種類」に従う
- 会話の完了・取り下げ、削除、worktree の片付けは `features/conversation-lifecycle.md` に従う
- worktree の作成と Codex のツールの登録に当たる制約は `DESIGN.md`「既知の制約」に従う
- 会話のリンクの API と画面の作りは `features/design-implementation.md`「会話の対応とリンク」に従い、この機能の分を足す

### 作成と配達の順

1. 呼び出しを受けたランナーは、実行の情報から元の会話とプロジェクトを得る。引数を検査し、元の会話ごとに直列に処理する。同じ題名の記録がすでにあれば「同じ題名の依頼の結果」に従う。作成中の記録を再開するときも、先に手順 2 の確認をする
2. 元の会話が `chat` で、実行が終わっておらず、終了しておらず、作業中 (`working`) で、プロジェクトの登録が解除されていないことを確かめる。届く前の指示が 1 件以上あれば、作成せずに「届く前の指示があります。作成を保留して、この番を終えてください」と返す
3. ランナーは `features/worktree-terminal.md`「作る場所と名前」の自動の名前で、新しい worktree を予約して作る。起点は手元の既定ブランチ (`refs/heads/<既定ブランチ>`) の先端とする。`git fetch` と `origin/<既定ブランチ>` は使わない (手元の既定ブランチに merge するため)。名前は既存の worktree、ブランチ、フォルダと重ならないように次の名前を使う。`worktrees` の行は `origin` を `user`、`branch_created` を真、`keep_after_conversation` を偽にする
4. 予約と作業場所の確認は、`features/design-implementation.md`「作成と配達の順」の 4 と同じように行う。Git の操作の前に `worktrees` と `conversation_creations` に予約を保存し、作成中は worktree の排他を取り、作った実体、ブランチ、先端のコミット、ロックを予約と照合する
5. ランナーは会話の作成と最初の指示をまとめて受け付ける。`conversations` の種類は `chat`、親とセッションは空、題名は入力の `title` とする。エージェント、接続先、モデル、許可の扱いは、作成時点の通常の新規会話と同じ規則で決め、元の会話の個別設定を写さない。最初の指示は `instruction` を本文とし、`images` を空、`origin` を `delegation` とする。同じトランザクションで `conversation_creations` の `target_id`、`source_seq` (元の会話のその時点の `last_seq`)、`completed_at` を確定する。どちらの会話の工程も変えない。確定の前に、元の会話と予約が変わっていないことを確かめ直す。元の会話が終了していないこと、作業中であること、プロジェクトが登録されたままであること、番が呼び出しのあいだに変わっていないこと、届く前の指示が無いことを見る。予約と worktree がそのままであることも確かめ、変わっていれば確定せずに作成途中の worktree と予約を片付ける
6. 保存後に新しい会話の AI に最初の指示を送り、作業を始めさせる。元の会話の詳細の更新を知らせ、新しい会話は一覧に出す。元の会話に返す結果は、新しい会話の `conversation_id`、`title`、`worktree`、`run_state` である

- 確定前の失敗では、設計から実装へ渡すときと同じく、照合できた未使用の worktree とブランチだけを片付けて予約を取り下げる。照合できない作業場所は消さず、場所を失敗の理由に添える。同じ依頼を送り直したときに、予約どおりの実体とブランチがあれば作成を再開する。ランナーの起動時に予約を自動で実行しない
- 元の会話が終了したときと削除されたときは、作成した会話を操作しない。元の会話を削除すると、`conversation_creations` の対応も外部キーで消える

### 同じ題名の依頼の結果

`conversation_creations` の主キーは、元の会話の ID (`source_id`) と依頼した題名 (`title`) の組である。`request_hash` は、前後の空白を除いた後の題名と最初の指示を固定のキー順で JSON にした値の SHA-256 とする。

| 記録 | 入力の内容 (`request_hash`) | 確定 | 作った会話 | 結果 |
| --- | --- | --- | --- | --- |
| 無い | どれでも | どれでも | どれでも | 新しく作る |
| ある (作成中) | 同じ | 空 | 無い | 予約どおりの worktree を使って作成を再開する。予約と実体が合わず、worktree もブランチも無ければ予約を取り下げて作り直す。実体があるのに合わなければ作成せず、場所を知らせる |
| ある (作成中) | 違う | 空 | 無い | 作成しない。同じ題名の会話が別の内容で準備されていると返す |
| ある (確定済み) | 同じ | あり | 残っている | 新しく作らず、`result` を `existing` にして作った会話の ID、現在の題名、作業の状態、作業場所を返す |
| ある (確定済み) | 同じ | あり | 削除済み | 作成しない。作った会話が削除されていると返す |
| ある (確定済み) | 違う | あり | どれでも | 作成しない。同じ題名の会話が別の内容で作成済みと返す |

- 同じ会話から別の題名で頼まれたら、別の会話を作る。1 つの会話から作る会話の数に上限は設けない
- 作った会話を改題しても、記録の `title` は依頼した題名のままにする。改題した後の題名で新しく頼むと、別の会話を作る
- 確定後に中断して同じ依頼が届いたときは、作った会話を作り直さず、記録した結果を返す

### 元の会話のリンク

AI が作った会話へは、元の会話の、AI が作った番の末尾にリンクを出す。リンクの位置は、作った後もその番から動かさない。リンクは元の会話から作った会話への一方向で、作った会話から元の会話へは出さない。

- ランナーは確定のトランザクションで、`conversation_creations` に作った会話の ID (`target_id`) と、確定した時点の元の会話の記録番号 (`source_seq`) を書く
- `GET /api/conversations/:id` の `relatedConversations` に、`conversation_creations` の `source_id` がその会話で確定済みの行を、`direction` を `created`、`id` を作った会話の ID、`title` を作った会話の現在の題名、`anchorSeq` を `source_seq` として入れる。作った会話が削除された行と、別のプロジェクトの会話は入れない。並びは `features/design-implementation.md`「会話の対応とリンク」に従う
- 画面は、`anchorSeq` を含む番の末尾に、独立した行で「作った会話へ　<題名>」と出す。Enter かダブルクリック (スマホはタップ) で同じタブでその会話を開く。題名が空なら「(題名なし)」とする。リンクの行の作りは `features/design-implementation.md`「会話の対応とリンク」と同じにする
- 同じ番で複数の会話を作ったときは、作った順に並べる
- 作った会話の最初の指示は、`origin` が `delegation` の発言として、「mantra」の札と本文を出す。本文は Markdown として整える。PC とスマホで同じ見せ方にし、開発者の発言としても判断の求めとしても数えない。表示の作りは `features/design-implementation.md`「PC とスマホの表示」の「初回の依頼」と同じにする
- 作った会話を改題したら、元の会話の詳細の更新を知らせ、リンクの題名を替える。作った会話を削除したら、削除の前に控えた元の会話の詳細の更新を知らせ、リンクを消す。元の会話を改題・削除しても、作った会話には知らせない
- 作った会話を終了してもリンクは残し、開いて読めるようにする。元の会話を終了してもリンクは残す。元の会話を削除すると、そのリンクと対応は消え、作った会話は残る
- 確定のあと、ランナーは元の会話に `conversation_parts` の空の `parts` を知らせ、開いている画面に詳細を読み直させる (`features/design-implementation.md`「会話の対応とリンク」)

| 操作・出来事 | PC | スマホ |
| --- | --- | --- |
| AI が新しい会話を作る | 元の会話の、AI が作った番の末尾に「作った会話へ　<題名>」のリンクが並ぶ。画面とカーソルを保つ | 元の会話の、AI が作った番の末尾に同じリンクが並ぶ。表示中の画面を保つ |
| リンクを選ぶ | 行にカーソルを置いて Enter を押すか、ダブルクリックすると、同じタブでその会話を開く | タップすると、同じタブでその会話を開く |
| 作った会話を開く | 最初の指示を「mantra」の小さな muted の文字の札の下に Markdown として整えて全文で出す。指示をまだ送っていない会話ではないので、入力欄は閉じたまま (i で開く) | 最初の指示を「mantra」の小さな muted の文字の札の下に左側に Markdown として整えて出し、本文は地の色を付けずに出す。入力欄には「返事を書く」と出す |
| 作った会話を改題する | 元の会話のリンクの題名が替わる | 同じ |
| 作った会話を削除する | 元の会話のリンクが消える | 同じ |

スケッチは `pc-conv--created` (元の会話)、`pc-conv--created-target` (作った会話)、`phone-chat--created` (元の会話)、`phone-chat--created-target` (作った会話) である。

### 最初の指示の表示と再開

- 作った会話の題名は、入力の `title` のままにする。最初の指示からの仮の題名と要約は行わない
- 作った会話の最初の指示への応答が始まる前に止まったときは、手動の再開でも利用枠が戻ったときの再開でも、再開の文に元の `instruction` を添える。規則は `features/design-implementation.md`「確定後の再開」に従う

### 作った会話の完了を知らせる

作った会話の実装がマージされて完了したら、ランナーは元の会話にアプリからの発言 (origin `child_merged`) を送る。元の会話が無い、削除されている、別のプロジェクト、終了している (完了・設計完了・取り下げ)、ペンディングの工程のときは知らせない。`run_state` が `waiting_answer`・`waiting_permission`・`stopped`・`failed`・`usage_limited` のとき、または `idle` で判断待ちの質問があるときも知らせない。元の会話が作業中なら、番の終わりに届ける。文面と条件は `features/merge-approval.md`「元の会話への知らせ」に従う。

### 作った会話の状態を読む

会話の AI は、ツール `list_created_conversations` で、その会話が作った会話の状態を読める。入出力は下の「作った会話の一覧を読むツール」に従う。

## API

### 新しい会話を作るツール

`create_conversation` は、呼び出した会話と同じプロジェクトに、新しい会話を作って最初の指示を送る。`chat` の主の AI にだけ渡す。呼び出しのたびに開発者に許可を求めない (`autoAllow` を真にする)。設定項目やハーネスへの依存は増やさない。

| 入力 | 型・制約 |
| --- | --- |
| `title` | 新しい会話の題名。前後の空白を除いて 1〜80 文字 (Unicode コードポイント)。改行と制御文字を含まない 1 行 |
| `instruction` | 新しい会話に送る最初の指示。前後の空白を除いて 1〜8,000 文字 (Unicode コードポイント)。改行を含んでよい |

- 上の 2 つだけを受け取る。余分な引数、空白だけの値、範囲の外の文字数は受け付けず、理由と直し方を日本語で返す
- 会話 ID、プロジェクト、作業ディレクトリ、起点のコミットは引数で受け取らない。呼び出した実行の会話と同じプロジェクトにだけ作る
- 題名は前後の空白を除いてそのまま新しい会話の題名にし、最初の指示からの題名の付け直しと要約は行わない
- 最初の指示は前後の空白を除き、画像を付けずに送る。文字列はシェルやコマンドとして実行しない
- ツールの説明で、複数の issue を会話ごとに分けて作業させるときに使うこと、主の AI が呼んでサブエージェントに委ねないこと、元の会話の履歴や変更を引き継がないことを伝える
- 成功は `isError: false` で、`text` に `{ result, conversation_id, title, worktree, run_state }` の JSON を返す。`result` は `started` (新しく作った) か `existing` (前の依頼で作った会話を返した)。`worktree` は新しい会話の作業ディレクトリのフォルダ名。成功は依頼の受け付けを示し、新しい会話の作業の完了は示さない
- 失敗は `isError: true` で、失敗した箇所と次にできることを日本語の 1〜2 文で返す。例は「同じ題名の会話が別の内容で作成済みです。題名を変えるか、前と同じ内容で送り直してください。」「作った会話は削除されています。同じ依頼で作り直すことはできません。必要なら別の題名で頼んでください。」「元の会話の状態が変わりました。読み直してから、もう一度お願いします。」である

### 作った会話の一覧を読むツール

`list_created_conversations` は、呼び出した会話が作った会話 (`conversation_creations` の `source_id` がその会話で `completed_at` がある行の `target_id`) のうち、残っている会話の一覧を返す。`chat` の主の AI にだけ渡す。呼び出しのたびに開発者に許可を求めない (`autoAllow` を真にする)。

- 入力は無い (空のオブジェクトを指定する)
- 成功は `isError: false` で、`text` に `{ conversations: [{ id, title, stage, run_state, ended }] }` の JSON を返す。`stage` は `features/conversation-stage.md`「会話の工程の決め方」で求めた現在の工程 (スレッドは含まない)、`run_state` は会話の実行の状態、`ended` は会話の工程が終了しているか (完了・設計完了・取り下げ) である。並びは作った順とする。作った会話が削除された行と、別のプロジェクトの会話は入れない
- 会話が無ければ `conversations` は空配列である
- ツールの説明で、作った会話の進み具合を確かめるときに使うこと、主の AI が呼んでサブエージェントに委ねないことを伝える

### リンクの取得

`GET /api/conversations/:id` の `relatedConversations` に、`direction` が `created` の要素を足す。形と位置は `features/design-implementation.md`「会話の対応とリンク」に従う。

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| ツールの入力の検査、題名と最初の指示の整え方、依頼のハッシュ (入出力を持たない関数) | ドメイン | `src/runner/modules/conversation/domain/conversation-creation.ts` | 作る |
| `create_conversation` の登録と応答 | アダプター (MCP) | `src/runner/modules/conversation/adapter/create-conversation-tool.ts` | 作る |
| 元の会話の確認、同じ題名の依頼の判定、worktree の作成から会話の確定と配達まで | ユースケース | `src/runner/modules/conversation/usecase/create-conversation.ts` | 作る |
| worktree の作成予約と照合、作成、片付け、初回指示の配達 (設計から実装への引き渡しと共用) | ユースケース | `src/runner/modules/conversation/usecase/worktree-conversation.ts` | 作る |
| 設計の完了の確認と、実装の依頼の組み立て。worktree と会話の開始は共通のユースケースを使う | ユースケース | `src/runner/modules/conversation/usecase/start-implementation.ts` | 足す |
| 予約と確定の保存 → conversation_creations, worktrees | インフラ (Repository) | `src/runner/modules/conversation/adapter/conversation-creation-store.ts` | 作る |
| テーブル定義とマイグレーション → conversation_creations | 共有 | `src/shared/db/schema.ts` | 足す |
| 最初の指示の出どころ `delegation` と、記録の形 | 共有 | `src/shared/events.ts` | 足す |
| 最初の指示の出どころの分類 (教訓) | ドメイン | `src/runner/modules/flow/domain/lessons.ts` | 足す |
| 最初の指示の再開に添える依頼の取り出し → conversation_events | インフラ | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 仮の題名の書き込みを、最初の指示 (`inputRecorded` を出す発言) のときだけにする → conversations | インフラ | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 作った会話を改題したときの元の会話への通知 (関連する会話の取得) → conversation_creations | インフラ | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 最初の指示を「mantra」の札で出す | UI | `src/front/lib/conversation/lines.ts` | 足す |
| 作った会話へのリンクの向きと文言 | 共有、UI | `src/shared/conversation/api.ts`、`src/front/lib/conversation/related.ts` | 足す |
| 元の会話の `relatedConversations` に作った会話のリンクを加える → conversation_creations, conversations | アダプター | `src/server/modules/conversation/adapter/repository.ts` | 足す |
| 作った会話を削除したときの元の会話の更新を知らせる (関連する会話の取得) → conversation_creations | アダプター | `src/server/modules/conversation/adapter/lifecycle-repository.ts` | 足す |
| ツールと共通の処理の組み立て | 組み立て | `src/runner/app.ts` | 足す |
| 作った会話の状態を読むツールの登録と応答 | アダプター (MCP) | `src/runner/modules/conversation/adapter/list-created-conversations-tool.ts` | 作る |
| 作った会話の一覧の読み出し → conversation_creations, conversations | アダプター | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 作った会話のマージが済んだときに、元の会話に `child_merged` の発言を送る (手順は features/merge-approval.md「元の会話への知らせ」) | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| Codex の `mantra_timeline` に `list_created_conversations` を足す | アダプター | `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 足す |
| Codex の `mantra_timeline` で、再開した会話からも新しい会話を作れるようにする | アダプター | `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 足す |

## エッジケースの決定

1. 空・最小データ: 題名と最初の指示が空か空白だけなら、新しい会話を作らない。1 文字ずつの題名と指示では作れる。作った会話が 1 件も無い会話には、作った会話へのリンクを出さない。作った会話の別のプロジェクトへの移動は無い。元の会話を削除すると対応も消え、作った会話だけが残る
2. 上限・境界値: 題名は 80 文字まで、最初の指示は 8,000 文字までをコードポイントで数え、超えたら切り捨てずに理由を返す。1 つの会話から作る会話の数に上限は設けない。1 回の呼び出しで作る会話は 1 つとする。1 つの番で複数の会話を作ったときは、作った順にリンクを並べる
3. エラー時に利用者へ見えるもの: 作成に失敗したときは、元の会話の AI に失敗の理由と次にできることを返し、元の会話にリンクを出さない。新しい会話も作らない。照合できない作業場所を残したときは、失敗の理由に場所を添える。既定ブランチの取得はしないので、`notice` は返さない。作った会話の AI が失敗で止まったときは、通常の会話と同じく、その会話に止まった理由を出す
4. 並行操作・二重実行: 同じ元の会話からの呼び出しは直列に処理する。同じ題名の依頼が重なったときは「同じ題名の依頼の結果」に従う。別の会話からの作成が重なっても、worktree の作成先の予約と排他で名前と実体の重複を防ぎ、重なった場合は次の自動の名前を使う。作成中に元の会話の番が変わったとき、止められたとき、終了したとき、プロジェクトの登録が解除されたときは確定せず、作成途中の worktree と予約を片付ける。作成中に届く前の指示が預けられたときは、作成を保留して番を終えさせ、届いた指示を読んでから決め直させる
5. 再表示時の整合: 作った会話のリンクと題名は、会話の詳細を読み直すたびに `conversation_creations` と `conversations` から求める。確定のあとに元の会話の詳細の更新を知らせ、配信が途切れた端末も開き直したときに読み直す。作成の完了前に画面が読み直してもリンクを出さない
6. 表示の寿命: リンクは作った会話を削除するまで残る。作った会話を改題すると題名が替わり、終了してもリンクは残る。元の会話を終了してもリンクは残り、削除すると対応と一緒に消える。作った会話の最初の指示は会話の記録とともに残る
7. 送る前のデータ: 元の会話の書きかけ、届く前の指示、送る前の回答、ストック、計画、添付画像を、新しい会話に渡さない。新しい会話の書きかけと計画は空から始まる。作成の呼び出しは元の会話の書きかけと預かった指示を変えない
8. 状態の移り変わり: 新しい会話は、作成した時点で最初の指示を受けた作業中の会話として現れる。最初の工程は空で、一覧では応答として扱われる。その後の状態の移り変わりは通常の会話と同じである。元の会話の工程は変えない。予約は確定のトランザクションで確定するか、失敗で取り下げるかのどちらかである
9. 自動で進むこと: 新しい会話の作成は、AI がツールを呼んだときに 1 回だけ行う。工程や計画の変化、再起動、PR の取得をきっかけにしない。失敗した作成のやり直しと、起動時の予約の再開は自動では行わない。作った会話の最初の応答前に止まったときの再開は、ほかの会話と同じ規則で自動の再開でも行う
10. 端末と画面をまたぐこと: リンクと新しい会話の状態はサーバーに 1 つだけ持ち、どの端末でも同じに見える。リンクは PC では Enter かダブルクリック、スマホではタップで同じタブに開く。画面を開いていない間も作った会話の AI は作業を続ける
11. 並びと数え方: 作った会話は、一覧、通知、タイムライン、統計で別の会話として数える。1 つの番で作った複数のリンクは作った順に並べる。元の会話のカードのカラムは、作成で工程を変えないのでそのままである。作った会話の題名は、指定した題名のまま数える
12. 既存への波及:
    - `origin` に `delegation` を足す。教訓を拾うときは `mantra` が会話に送った発言として扱い、開発者の発言に数えない。開発者の発言を使う確認、承認の根拠、題名の最初の指示には含めない。作業時間の数え方 (`features/work-monitor.md`「作業の状況の求め方」) でも、`delegation` の `user_message` を番の始まりとして扱う
    - 仮の題名の書き込みは、`inputRecorded` を出す発言 (`origin` が `developer`・`stock`・`queued`・`interrupt`・`answer_text` の `user_message`) のときだけにする。`delegation` と `implementation` の最初の指示で、指定した題名が最初の行に変わらないようにする
    - 設計から実装への引き渡しは、worktree の作成と会話の開始を共通のユースケースに移す。`complete_design` の入力、二重作成の考え方、結果は変えない。作業場所の照合と作成の規則は `features/design-implementation.md`「作成と配達の順」の新しい手順に従い、設計の会話が worktree で作業しているときはその worktree を引き継いで新しい worktree を作らない
    - `relatedConversations` の `direction` に `created` を足す。設計と実装のリンクの扱いと、`direction` が `design` か `implementation` のときの動きは変えない。フロントの `relatedLinkText` と `relatedTargets` は、`created` を実装側と同じく番の末尾に置く
    - Codex の `mantra_timeline` に `create_conversation` を足し、`dynamicTools` と `mantra_import` には入れない。既存の会話を再開しても使える。新しい会話を作るたびに `conversations.stage` や計画の記録を足さない
    - 会話の削除で関連する会話に詳細の更新を知らせる処理と、改題で関連する会話に知らせる処理は、作った会話を削除・改題したときに元の会話へ知らせる分も含める。既存の設計と実装のリンクの知らせ方は変えない
    - 会話のツールの一覧をそのまま比べる `src/server/modules/conversation/adapter/http.test.ts` と、`mantra_timeline` で公開するツールを比べる `src/runner/modules/conversation/adapter/timeline-mcp.test.ts`、Codex のツールの一覧を比べる `src/runner/modules/conversation/adapter/codex-app-server.test.ts` は、`create_conversation` と `list_created_conversations` を足した一覧に合わせる。`features/conversation.md`「AI に渡すツール」と `features/agent.md`「アプリのツール」の一覧にも `list_created_conversations` を足す。`src/server/modules/conversation/adapter/design-links.integration.test.ts`、`src/front/lib/conversation/related.test.ts`、`src/server/lifecycle-delete-link.test.ts` は、作った会話へのリンクと知らせの分を足す。画面の見本のデータ (`docs/design/UI_SKETCH.html`) は、作った会話の画面 (`pc-conv--created`、`pc-conv--created-target`、`phone-chat--created`、`phone-chat--created-target`) を足す

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-099）会話で AI に複数の issue を会話ごとに分けて作業するよう頼むと、AI が issue ごとに新しい会話を作り、それぞれが新しい worktree と新しいセッションで最初の指示を受けて作業を始める | E2E |
| （US-099）元の会話の、AI が作った番の末尾に「作った会話へ　<題名>」のリンクが並び、Enter を押すと同じタブで作った会話が開く | E2E |
| （US-099）作った会話は、元の会話の履歴、計画、未送信の内容、変更を引き継がず、指定した題名と最初の指示だけを受け取る | 結合 |
| （US-099）作った会話は、作成時点のプロジェクトの設定 (エージェント、接続先、モデル、許可の扱い) で動き、元の会話の個別の設定を写さない | 結合 |
| （US-099）作った会話の最初の指示は「あなた」ではなく「mantra」の札で Markdown として整えて表示され、開発者の発言として数えない | 単体 |
| （US-099）作った会話を改題すると元の会話のリンクの題名が替わり、削除するとリンクが消える。終了した会話へのリンクも残る | 結合 |
| （US-099）スマホでも元の会話の、AI が作った番の末尾に作った会話へのリンクが並び、タップすると同じタブでその会話を開く | 単体 |
| （US-099）同じ会話から同じ題名で同じ内容の作成を頼み直すと、新しい会話を作らずに、作った会話の ID、題名、作業の状態を返す。同じ題名で違う内容を頼むと、作らずに理由を返す | 結合 |
| （US-099）作成の途中で失敗したときは、照合できた worktree と予約を片付けて失敗の理由を返す。片付けられなかった worktree は残して場所を知らせ、同じ依頼を送り直すと予約どおりなら再開する。作った会話を削除した後は、同じ依頼で作り直さず、削除されていることを返す | 結合 |
| （US-099）作成中に元の会話の番が変わったときと、開発者が次の指示を預けたときは、新しい会話を確定せず、作成途中の worktree と予約を片付ける | 結合 |
| （US-099）作った会話の最初の応答が始まる前に止まったときは、手動の再開でも利用枠が戻ったときの再開でも、元の最初の指示を添えて続きを行う | 結合 |
| （US-099）元の会話を完了・取り下げにしても削除しても、作った会話の作業は続く。作った会話の worktree は、その会話を完了・取り下げにすると通常の会話と同じ条件で消える | 結合 |
| （US-099）作った会話の worktree は、手元の既定ブランチの先端から作られる。`git fetch` と `origin/<既定ブランチ>` は使わない | 結合 |
| （US-099）`list_created_conversations` は、その会話が作った残っている会話の id・題名・工程・実行の状態・終了しているかを、作った順に返す | 結合 |
| （US-099）作った会話の実装がマージされると、元の会話に `child_merged` の発言が届く | 結合 |
| （US-099）元の会話が終了しているかペンディングの工程か、質問待ちか許可待ちか止まった状態か `idle` で判断待ちの質問があるなら、`child_merged` の発言を送らない | 結合 |
| （US-099）題名が 80 文字を超えるか改行を含むとき、最初の指示が 8,000 文字を超えるか空白だけのときは、新しい会話を作らずに理由を返す | 単体 |
| （US-099）元の会話が終了している、作業中でない、またはプロジェクトの登録が解除されているときは、新しい会話を作らない | 結合 |

- 結合は本物の SQLite と、Agent SDK の偽物、git の偽物で確かめる。偽物の AI に `create_conversation` を呼ばせ、新しい会話の実行が開いて最初の指示を受け取るところまでを確かめる。単体では入力の検査と依頼のハッシュを境界の文字数と不正な引数で確かめ、入出力を持たない題名と指示の整え方・依頼のハッシュの性質は property テストでも確かめる
- E2E は、偽物の AI が元の会話で `create_conversation` を呼び、新しい worktree で作られた会話が一覧に加わり、元の会話のリンクから同じタブで開くまでを通す

E2E 対象動線: （US-099）会話で AI に複数の issue を会話ごとに分けて作業するよう頼むと、AI が issue ごとに新しい会話を作り、それぞれが新しい worktree と新しいセッションで最初の指示を受けて作業を始める

E2E 対象動線: （US-099）元の会話の、AI が作った番の末尾に「作った会話へ　<題名>」のリンクが並び、Enter を押すと同じタブで作った会話が開く
