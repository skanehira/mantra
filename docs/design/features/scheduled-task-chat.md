# 定期タスクを AI と話して編集

- 種別: 機能設計書
- 対象 UC: UC-019 (docs/design/USECASES.md)

## 何を作るか

定期タスクの画面で、タスクを AI と話して直す会話を、通常の会話の画面と同じ見た目と操作で使える機能である。会話の AI は定期タスクのツールでタスクを読み、変えて保存する。PC の広い画面では、左に会話、右に今の設定の欄を並べる。新規作成の画面では、会話の AI に頼んでタスクを作り、作ったタスクの詳細を開く。

**使う人**: 定期タスクを書き換える開発者。

**流れ**:

1. 開発者が定期タスクの詳細のルールの画面を開く。PC の広い画面では、左に会話、右に設定の欄が並ぶ
2. 会話がまだ無ければ「会話を始める」を押す。スマホと狭い PC では「AI と編集する」を押すと会話の画面が開く
3. 通常の会話の画面と同じように、会話の欄に直したいことを書いて送る
4. AI が返事を書き、必要なら定期タスクのツールでタスクを変えて保存する。設定の欄は保存された値に変わる
5. 新規作成の画面では、会話で頼むと AI がタスクを作り、そのタスクの詳細の画面を開く

**主な決まり**:

- 編集の会話は通常の会話で、タスクのプロジェクトのディレクトリで始め、会話の一覧にも並ぶ。AI は通常の会話の AI で、定期タスクのツールでタスクを読み、変えて保存する (BR-188)
- 1 つのタスクは 1 つの編集の会話を持つ。会話を削除すると紐付けが外れ、タスクを削除しても会話は残る (BR-188)
- 会話の AI には、その会話がタスクの編集のための会話であることと、タスクの id を、システムプロンプトの追記で伝える (BR-188)
- PC の主のウィンドウが広いときは左に会話、右に設定の欄を並べる。狭いときとスマホでは、ボタンで会話の画面を開く (BR-188)
- 新規作成の画面で会話の AI がタスクを作ると、その会話がタスクの編集の会話になり、作ったタスクの詳細を開く (BR-188)
- 会話の AI がタスクを変えると、設定の欄は表示のあいだは新しい値に変わり、書き換えている途中なら既存の競合の表示になる (BR-188)

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 編集の会話の紐付け | デシジョンテーブル, 不変条件 | 状態機械: 紐付けはタスクの列と会話の行の有無で決まり、移り変わる状態を持たない |
| 会話の作成と紐付け | シーケンス | 状態機械: 会話の作成と紐付けを 1 つの取引で行う順序と、途中の失敗の扱いを決める |
| 会話の AI への追加の指示 | 契約 | 状態機械: 会話を開くたびに紐付けから文を決め、呼び出しの形は `features/agent.md` に従う |
| 新規作成の画面の会話からタスクを作る | シーケンス | 状態機械: 会話の画面で AI が作る、画面が結び付いたタスクを見つけて詳細を開く、の順と途中の失敗を決める |
| 詳細と新規作成の画面の並び | なし | 状態機械: 主のウィンドウの幅と会話の有無から並びが決まり、移り変わらない |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| アクセシビリティ | 未整備 (一般の手順で書く) | 詳細と新規作成の画面 (PC とスマホ) で、会話の欄と設定の欄をキーボードと読み上げで使える。PC の広い画面では、会話は通常の会話の画面と同じキーで、設定の欄は Tab と Enter で操作する。狭い画面とスマホでは、ボタンで会話の画面を開き、戻るで設定に戻る | 通常の会話の画面の部品とキー、通常の部品のページの欄とボタン、主のウィンドウの幅のコンテナクエリ、スマホの 44px 以上のボタン | 色だけで状態を伝えない。フォーカスを奪わない。会話の欄と設定の欄のあいだでフォーカスを移せる。会話の欄では、フォーカスがあるあいだ通常の会話の画面と同じキーを使い、ページのキーは使わない。設定の欄では Tab で移り、Enter でボタンを押す | 条件: 定期タスクの詳細と新規作成の画面 (PC の広い幅と狭い幅、スマホ) を描く。手順: `CI=1 vp test --run src/front/pages/schedule/schedule-page.test.tsx src/front/phone/screens/ScheduleScreens.test.tsx` を流す。合格の基準: 主のウィンドウが 56rem 以上のとき左に会話の欄、右に設定の欄が並び、56rem より狭いときとスマホでは設定の欄だけが出て「AI と編集する」(新規作成では「AI と話して作る」) のボタンが出る。ボタンで会話の画面が開き、戻ると設定の画面に戻る。会話の欄にフォーカスがあるあいだは通常の会話の画面と同じキー (i、Enter、Esc、Space のプレフィックス) が働き、設定の欄へ Tab で移れる。会話がまだ無いときは「会話を始める」のボタンが出る |
| データ量・境界 | 未整備 (一般の手順で書く) | 会話を増やしすぎず、会話を消してもタスクの紐付けが壊れないようにする | 1 つのタスクに編集の会話は 1 つ。作成の要求を 2 回送っても会話は 1 つ。会話を削除すると紐付けを空にし、タスクを削除しても会話は残す。編集の会話は通常の会話と同じく自動で消える | 古い会話を消したときに紐付けが残らない。タスクの題名を変えても会話の題名は変えない。会話の題名を変えてもタスクの題名は変えない | 条件: タスク 1 件と、その編集の会話を用意する。手順: `CI=1 vp test --run src/runner/modules/schedule/schedule-integration.test.ts src/server/modules/schedule/adapter/schedule-routes.test.ts` を流す。合格の基準: 作成の要求を 2 回送っても会話は 1 つで、同じ会話の id が返る。会話を削除すると `edit_conversation_id` が空になり、`revision` は変わらない。タスクを削除しても会話と発言は残る。ランナーを起動し直すと、残っていない会話を指す紐付けが空になる |
| 同時実行・二重実行 | `concurrency.md`「いつ選ぶか」「よくある手段と考慮すべきこと」「検証の手順」 | 会話の作成と紐付けが重なっても会話を 2 つ作らず、会話の AI と画面の保存が重なっても片方だけが保存される | 会話の作成と紐付けは定期タスクの列 (FIFO) で 1 つの取引で行い、残っている会話があればそれを返す。画面の保存は `expected_revision` を付け、AI のツールは `schedule_view` で読んだ版を付ける。どちらも版が合わなければ 409 で何も書かない | 確認と書き込みのあいだに別の操作が割り込まないこと。会話を削除するのと紐付けを作るのが重なったときの扱い。会話の AI がタスクを変えるのと、開発者が設定の欄で保存するのが重なったときの扱い | 条件: 偽物の時計と本物の SQLite、Agent SDK の偽物で、タスク 1 件と、定期タスクのツールを呼ぶ台本を用意する。手順: `CI=1 vp test --run src/runner/modules/schedule/schedule-integration.test.ts` を流す。合格の基準: (1) 会話の作成の要求を同時に 2 回送っても、会話は 1 つだけ作られ、紐付けも 1 つだけ。(2) 会話を削除するのと同じあいだに作成の要求が届いても、残っていない会話は紐付けない (会話は 1 つだけ作るか、作らない)。(3) 会話の AI が `schedule_view` で読んだあと、開発者が設定の欄で先に保存すると、AI の `schedule_edit` は版が合わないので 409 で断られ、タスクは開発者の保存のままになる。AI が先に保存したときは、開発者の保存が 409 になる |
| 外部依存・障害 | 未整備 (一般の手順で書く) | 会話の作成に失敗しても、タスクと設定の欄を失わない。会話の AI の失敗は通常の会話と同じに見られる | 会話の作成はプロジェクトが登録されているときだけ行い、失敗したらタスクを変えずに理由を返す。会話の AI の失敗は通常の会話の失敗の表示に従う | 失敗の理由を利用者に見せる。プロジェクトの登録が解除されているときは会話を作らず、理由を出す。ランナーが起動し直しても紐付けと会話は残る | 条件: 本物の SQLite と偽物の時計で、(1) プロジェクトの登録を解除してから会話の作成を頼む、(2) 会話の作成の途中で失敗させる、(3) 会話の AI が失敗する。手順: `CI=1 vp test --run src/runner/modules/schedule/schedule-integration.test.ts` を流す。合格の基準: (1) 会話を作らず、409 で理由を返し、タスクと紐付けは変わらない。(2) 会話も紐付けも残らず、タスクは変わらない。(3) 通常の会話の失敗の表示 (「止まっています」と「再開する」) が出て、設定の欄は使えるままである |

当てはまらないと確認した特性:
- 性能: 会話の画面とタスクの画面の既存の読み出しを使う。新しい一覧・検索・集計を足さず、件数の上限も変えない
- セキュリティ: 開発者 1 人が自分のタスクと会話を扱うだけである。会話の AI のツールの権限と検査は既存の `features/scheduled-tasks.md`「AI に渡すツール」のままにする

## 入出力と振る舞い

### この機能の前提

- タスクの項目の形、入力の検査、エージェントと API プロバイダーとモデルの組、実行時刻の規則、配達先の規則は `features/scheduled-tasks.md` に従う
- 会話の画面、キー、入力欄、発言の表示、題名、AI の実行、工程は `features/conversation.md` と `features/buffer-ui.md` に従う。スマホの会話の画面は `features/phone.md` に従う
- 会話の作成と worktree の規則は `features/conversation.md`「会話を始めるモーダル」と `features/worktree-terminal.md` に従う
- 会話の AI に渡す定期タスクのツール (schedule_create・schedule_list・schedule_view・schedule_edit) と追加の指示は `features/scheduled-tasks.md`「AI に渡すツール」と `features/app-guide.md`「AI への追加の指示」に従う
- 会話を消したときの紐付けの解除は `features/scheduled-tasks.md`「会話の削除による紐付けの解除」に従い、本書で編集の会話の分を足す
- 画面の URL、通常の部品のページ、見た目の決まりは `features/buffer-ui.md` に従う
- 配信は `features/runtime.md`「配信 (`/ws`)」の `app` の `schedule_changed` を使う

### 編集の会話の持ち方

| 項目 | 内容 |
| --- | --- |
| `scheduled_tasks.edit_conversation_id` | そのタスクの編集の会話の id (空を許す)。1 つのタスクに 1 つ。1 つの会話が複数のタスクの編集の会話になれる (同じ会話の AI が `schedule_create` を複数回呼んだとき) |

- 編集の会話は通常の `chat` の会話である。会話の一覧・左のツリー・切り替えの窓・検索に普通に並び、完了・取り下げ・削除・改題は通常の会話と同じにできる
- タスクを削除しても会話は残す (紐付けはタスクの行と一緒に消える)
- タスクの題名を変えても、会話の題名は変えない。会話の題名を変えても、タスクの題名は変えない
- 会話の題名は「<タスクの題名> の編集」とする。100 文字を超えるときは、タスクの題名の先頭 96 文字に「 の編集」を付ける (会話の題名は 1〜100 文字)
- タスクのプロジェクトを変えても、編集の会話は変えない。会話は作ったときのプロジェクトのディレクトリのままである
- タスクの表し方 (API) に `editConversationId` を足す。編集の会話があり、その会話が残っているときはその id、無いか残っていないときは `null` にする
- 会話に結び付いたタスク (時計と印、検索の件数) の 4 つ目に、編集の会話を足す: `edit_conversation_id` がその会話のタスク。`features/scheduled-tasks.md`「会話の見出しの時計と印」と、その集計 (`features/inbox.md`、`features/switcher.md`、`features/conversation-lifecycle.md`) を合わせる
- 1 つの会話が複数のタスクの編集の会話になれるのは、同じ会話の AI が `schedule_create` を複数回呼んだときである。このときは、会話の AI への追加の指示にタスクごとに 1 文を並べ、`GET /api/schedule/conversations/:conversationId/task` は最も新しく作られたタスクを返す

**編集の会話の紐付けの決まり**:

| タスクの `edit_conversation_id` | その会話が残っている | 結果 |
| --- | --- | --- |
| 空 | どれでも | 編集の会話は無い。詳細に「会話を始める」を出す。`editConversationId` は `null` |
| 値がある | はい | その会話を使う。`editConversationId` はその id |
| 値がある | いいえ | 編集の会話は無いものとして扱う。`editConversationId` は `null` にする。残っていない紐付けはランナーの起動時と会話の削除のあとに空にする |

- 残っていない紐付けを空にするときは `revision` を進めない (設定の欄の値に関わらないので、書き換えている途中の欄を競合にしない)
- 会話の削除による解除では、その会話を `edit_conversation_id` に持つタスクの `edit_conversation_id` も空にする。手動の削除と自動の削除の同じ経路 (「会話の削除による紐付けの解除」) で行い、起動時にも行う。変えたタスクがあれば知らせ `schedule` を出す

### 会話の作成と紐付け

1. 画面のサーバーは `POST /api/schedule/tasks/:id/edit-conversation` を受け、ランナーの口へ渡す
2. ランナーは定期タスクの列 (FIFO) で、タスクがあることと、本文が空のオブジェクトであることを確かめる
3. タスクに残っている編集の会話があれば、新しく作らず、その会話の id を返す (`created` は偽)。何も変えないので、知らせは出さない
4. タスクのプロジェクトが登録されていることを確かめる。登録が解除されているときは 409 `conflict` (`details.reason` は `target_unavailable`) で、会話を作らない
5. 通常の新しい会話と同じ規則で、会話の行を作る。プロジェクトのディレクトリで始め (`worktree_id` は空)、`kind` は `chat`、`agent` と `api_provider` は作成時点のプロジェクトの実効値、`model_override` は空 (個別指定なし)、題名は「<タスクの題名> の編集」とする。更新中のゲートで断られたら 409 `conflict` で、会話を作らない (更新中の理由を `message` に入れ、`details.reason` は付けない)
6. 会話の行の作成と同じ取引で、`scheduled_tasks.edit_conversation_id` をその会話の id にする
7. 知らせ `schedule` を出し、200 で `{ "conversationId", "created": true }` を返す

- 会話の作成の順と規則は `features/conversation.md`「会話を始めるモーダル」の `workspace.kind` が `project` のときと同じにする (更新中のゲート、プロジェクトの実行の予約、セッションは新しく、履歴は無く、指示をまだ送っていない会話なので、開くと入力欄が開いて Insert モードになる)
- 会話の行の作成と `scheduled_tasks.edit_conversation_id` の更新は 1 つの取引で行う。取引の外で失敗したときは、会話の行を残さず、タスクも変えない
- 同じ要求が 2 回届いても、残っている会話があればそれを返し、会話を 2 つ作らない
- 会話の行の作成は、`src/runner/modules/conversation/usecase/start.ts` の会話の作成の口を、タスクの更新を同じ取引で書けるように広げて使う

### 会話の AI への追加の指示と、タスクを変えるとき

- 会話のシステムプロンプトの追記 (`features/agent.md` の仕組み) に、その会話がタスクの編集の会話であるとき、タスクごとに 1 文を足す。文は「この会話は定期タスク「<題名>」(id: <id>) の編集のための会話です。タスクの内容は mcp__mantra__schedule_view、変更は mcp__mantra__schedule_edit で保存できます。」とする
- この文は、`scheduled_tasks.edit_conversation_id` がその会話のタスクから作り、要求ごとに作り直す。その会話のタスクが無いときは足さない
- そのため、タスクの編集の会話では、システムプロンプトの記録を使わず、要求ごとに作り直す (スレッドと同じく `systemPromptSnapshot` を偽にする)。新規作成の画面の会話からタスクを作ったときや、`schedule_create` であとから編集の会話になった会話でも、紐付いたあとの要求からこの 1 文が入る
- 会話の AI は通常の会話の AI と同じで、定期タスクのツールをそのまま使える。タスクの項目の変更は `schedule_edit` で保存し、画面と同じ検査と規則 (`features/scheduled-tasks.md`「タスクの状態と操作の結果」) を通る。AI はプロジェクトのファイルも読める (通常の会話と同じ)
- 会話の AI は `schedule_view` で読んだ `revision` を `expected_revision` に付けて `schedule_edit` を呼ぶ (`features/app-guide.md` の文)。付けずに送ったときは、その時点のタスクに当てる
- AI がタスクを変えると、ランナーは知らせ `schedule` を出し、画面のサーバーは `schedule_changed` を配る。詳細の画面はタスクを読み直し、設定の欄が表示のときは新しい値に変わる。欄を書き換えている途中なら、既存の競合の表示になる (`features/scheduled-tasks.md`「タスクの編集の欄」の「外から更新が届く」)
- AI が `schedule_create` を呼んだときは、作ったタスクの編集の会話を、呼んだ会話にする (タスクに編集の会話がまだ無いとき)。これは `schedule_create` の会話 ID を使う既存の規則 (関わった会話に足す) と同じ取引で行う

### 新規作成の画面の会話

- 新規作成の画面でも、会話は通常の会話を新しく作る。作成する会話のプロジェクトは、その時点で選んでいるプロジェクトとし、プロジェクトのディレクトリで始める (`POST /api/conversations` の `workspace.kind` を `project` にする)
- 会話を始めたあとは、プロジェクトの欄を変えられなくする (理由の文「会話を始めたプロジェクトのままです」を添える)
- 作成画面の欄の値は AI に渡さない。AI は話した内容から作る。欄の値から作るのは、開発者が「作成する」を押したときだけである
- 会話の AI が `schedule_create` でタスクを作ると、その会話がタスクの編集の会話になる (「会話の AI への追加の指示と、タスクを変えるとき」)。画面は `schedule_changed` を受けたら `GET /api/schedule/conversations/:conversationId/task` を読み、タスクがあればそのタスクの詳細を開く
- 会話を始めたあとに「作成する」を押したときは、作成の本文に `edit_conversation_id` としてその会話を入れる。タスクの作成と会話の紐付けは 1 つの取引で行い、紐付けが受け付けられないときはタスクを作らず、理由を出して欄の値を保つ
- 会話を始めたあとに「やめる」を押したときと画面を離れるときは、会話を消さない (通常の会話として一覧に残る)
- 主のウィンドウの幅が 56rem 以上のとき、会話を始めたあとの画面の URL は `/schedule/new?chat=<会話の id>` とする。画面を読み込み直すと、その会話を左の列に読み直して続きを話せる
- 主のウィンドウの幅が 56rem より狭いときとスマホでは、新規作成の画面から会話を開くときに新規作成の画面を置き換える。会話の画面から戻ると一覧に戻る

### 画面 (PC)

- 詳細のルールのタブは、主のウィンドウの幅が 56rem 以上のとき、ページの枠を 72rem まで広げ、見出しとタブの下を 2 列にする。左の列に編集の会話、右の列 (32rem) に今の設定の欄 (題名・指示・配達先・プロジェクト・エージェントと API プロバイダーとモデル・実行時刻・保存と操作の行) を置く
- 右の列は欄の部分だけが縦にスクロールし、その下にフッターを置く。フッターは上端に区切り線を置き、通常の高さのウィンドウでは常に見える (ウィンドウが低いときはページ全体をスクロールして見る)。書き換えているときは「保存する」「変更を取り消す」の行を置き、操作の行 (一時停止 / 再開、今すぐ実行、削除する) は常に置く
- 保存または作成の失敗の理由と競合の案内 (「最新を読み込む」を含む) は、フッターに置き、保存する・作成するの行のすぐ上に出す。配達できない理由と一時停止中・終了の案内は欄の部分の先頭に出す
- 欄の部分のスクロール領域はフォーカスを受け取らず (Tab の順番を増やさない)、Tab で欄へ移るとブラウザがその欄を見える位置までスクロールする。欄の部分の最小の高さは 6rem とする。カードの最小の高さは、見出しとタブ・欄の部分の 6rem・フッターの実際の高さ (競合の案内と書き換え中の行を含む) の合計とする。欄の部分が 6rem より小さくなるときは、ページ全体が縦にスクロールする。競合の案内や書き換え中の行でフッターが高くなっても、フッターは切れない。指示の欄の高さが欄の部分より高くなるときは欄の部分が縦にスクロールし、内容が最大の高さを超えるときは指示の欄の中もスクロールする
- 左の列の上に、会話の題名 (13px の太字) と「会話の画面で開く」のボタンを置く。ボタンを押すと、その会話の画面 (`/conversations/<id>`) を同じ分割ウィンドウで開く
- 左の列には、その会話の画面の本文と入力欄を、通常の会話の画面と同じ部品・同じ見た目・同じキーで置く。見出しとタブの下の区画は、会話の画面と同じく Vim のバッファで、`i` で入力欄を開き、Normal で Enter を押すと送る
- 左の列の会話は、主のウィンドウの分割とは別の会話の窓として controller に登録する (分割の木には入れず、フォーカスとキーはこの窓の中で完結する)。窓のキーは分割ごとに別にする (`<splitId>:schedule-conversation`)。`active`・Space のプレフィックス・入力欄の状態は、ページの `main` と分けて会話の窓が持つ。ページのキー (`usePageKeys`) は、フォーカスが会話の窓にあるあいだは働かず、ページの `onFocus` で会話の窓へフォーカスを移さない。ステータス行のモードは、フォーカスが会話の窓にあるときだけそのモードを出す。位置の記憶は、その会話とこの画面の組 (`/schedule/<id>:conversation`) で持つ。入力欄は通常の会話の画面の入力欄 (`PromptEditor`) を、通常の入力欄の登録の口 (`PromptSpec.registration`) でその窓の中に描く
- 編集の会話がまだ無いときは、左の列に「まだ会話はありません。会話を始めると、AI と話してこのタスクを直せます。」と「会話を始める」のボタンを置く。押すと会話を作り、左の列にその会話を出す (入力欄は開いて Insert モード)
- 主のウィンドウの幅が 56rem より狭いときは 1 列にし、設定の欄だけを出す。操作の行の下に「AI と編集する」のボタンを置き、押すと会話の画面 (`/conversations/<id>`) を同じ分割ウィンドウで開く。会話がまだ無ければ会話を作ってから開く。戻ると (履歴で戻る) 詳細の画面に戻る
- フォーカスが会話の本文・入力欄にあるあいだは、通常の会話の画面と同じキーを使い、ページのキーは使わない。対象は Normal と Insert、`i`、Enter、Esc、Space のプレフィックスとアプリのキーの割り当てである。フォーカスが設定の欄・ボタンにあるあいだは、通常の部品のページのキー (Tab、Enter、Space のプレフィックス) を使う
- 画面を開くと、編集の会話があるときは会話の本文にフォーカスを置く。会話がまだ無いときはページの枠にフォーカスを置く
- 会話の本文 (Normal) の `Tab` を押すと、右の設定の欄の最初の欄へフォーカスを移す。設定の欄の最後のボタンのあとの `Tab` で、会話の本文へフォーカスを戻す (会話の本文と設定の欄のあいだの行き来だけ、この画面で足す)
- 会話の欄と設定の欄は、それぞれの規則で独立して動く。AI がタスクを変えたときは、設定の欄が表示のときは新しい値に変わり、書き換えている途中なら既存の競合の表示になる
- 新規作成の画面も同じ並びにする。56rem 以上のときは左の列に会話 (まだ無ければ「会話を始める」)、右の列に作成の欄と「作成する」「やめる」の行を置く。右の列は作成の欄の部分だけが縦にスクロールし、「作成する」「やめる」の行をフッターに置いて列の下に固定する。フッターは通常の高さのウィンドウでは常に見える (ウィンドウが低いときはページ全体をスクロールして見る)。作成に失敗した理由は、フッターの「作成する」「やめる」の行のすぐ上に出す。56rem より狭いときは 1 列にし、作成の欄の下に「AI と話して作る」のボタンを置く。押すと会話を作り、その会話の画面 (`/conversations/<id>?schedule_new=1`) へ移る (新規作成の画面を置き換える)
- 新規作成の画面で会話を始めたら、56rem 以上のときは URL を `/schedule/new?chat=<会話の id>` に置き換える (履歴は積まない)。画面を読み込み直すと、その会話を左の列に読み直す
- 新規作成の画面で会話を始めたあと、AI がタスクを作ったら、そのタスクの詳細の画面へ移る。会話はそのタスクの編集の会話なので、詳細の左の列に同じ会話が出る
- 会話の画面で `schedule_new=1` が付いているとき (新規作成の画面から開いたとき) は、配信の `schedule_changed` を受けたら `GET /api/schedule/conversations/:id/task` を読む。タスクがあれば、そのタスクの詳細の画面に置き換わる

### 画面 (スマホ)

- 詳細のルールのタブの操作の行の下に「AI と編集する」のボタン (44px 以上の高さ) と、muted の 12px で「話して頼むと、AI がタスクを変えて保存します。少しの直しは上の欄で直接できます。」と出す。押すと会話の画面 (`/conversations/<id>`) を開く。会話がまだ無ければ会話を作ってから開く
- 会話の画面は通常の会話の画面 (スマホ) で、戻ると詳細の画面に戻る。詳細の画面は `schedule_changed` で読み直し、設定の欄が表示のときは新しい値に変わる
- 新規作成の画面では、作成の欄の下 (下に固定した「作成する」「やめる」の行の上) に「AI と話して作る」のボタン (44px 以上) を置く。押すと会話を作り、その会話の画面 (`/conversations/<id>?schedule_new=1`) を開く (新規作成の画面を置き換える)
- 会話の画面で `schedule_new=1` が付いているときは、配信の `schedule_changed` を受けたら `GET /api/schedule/conversations/:id/task` を読む。タスクがあれば、そのタスクの詳細の画面に置き換わる。戻ると一覧に戻る
- 新規作成の画面で会話を始めたあと、プロジェクトの欄は変えられなくなる (「会話を始めたプロジェクトのままです」と出す)
- 詳細の画面で会話の画面を開いて戻ったときは、設定の欄は初めの値に戻る (欄の書きかけは画面を移ると捨てる、既存の規則と同じ)

### 配信と更新

- ランナーは、会話を作ったときと、会話の削除による紐付けの解除と起動時の修復でタスクを変えたときと、タスクの作成で会話を紐付けたときに、知らせ `schedule` を出す (`features/scheduled-tasks.md`「配信と更新」と同じ)
- 会話の AI が `schedule_edit` や `schedule_create` でタスクを変えたときの知らせは、既存の定期タスクのツールの規則による (`schedule_changed` を配る)
- 詳細と新規作成の画面 (PC とスマホ) は、配信の `app` の `schedule_changed` を受けたら、タスクを読み直す。新規作成の画面で会話を始めているときと、会話の画面に `schedule_new=1` が付いているときは、`GET /api/schedule/conversations/:id/task` も読む

## API

定期タスクの API と同じく `/api/schedule` の下に置く。応答の時刻は Unix ミリ秒の整数とし、エラーの形と共通のコードは `DESIGN.md`「横断規約 > エラー応答」に従う。

### タスクの形に足す値

タスクの形 (GET /api/schedule/tasks/:id など) に `editConversationId` を足す。編集の会話があり、その会話が残っているときはその id、無いか残っていないときは `null` とする。

### POST /api/schedule/tasks/:id/edit-conversation

タスクの編集の会話を用意する。無ければ作り、残っている会話があればそれを返す。

- 本文: `{}`
- 200: `{ "conversationId": "<会話の id>", "created": <真偽> }`。`created` は新しく会話を作ったとき真、残っている会話を返したときは偽
- 400 `invalid_input`: 本文の形が合わない
- 404 `not_found`: タスクが無い
- 409 `conflict`: プロジェクトの登録が解除されている (`details.reason` は `target_unavailable`)、または更新中のゲートで断られた (`details.reason` は付けない)
- 503 `runner_unavailable`

### GET /api/schedule/conversations/:conversationId/task

その会話を編集の会話に持つタスクを返す (新規作成の画面で、AI がタスクを作ったか確かめる)。

- 200: `{ "task": <タスクの形> }`。複数のタスクがその会話を編集の会話に持つときは、最も新しく作られたタスクを返す
- 404 `not_found`: その会話を編集の会話に持つタスクが無い

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| `editConversationId` を足す | 共有 | `src/shared/schedule/api.ts` | 足す |
| ランナーへの口 (`/schedule/tasks/:id/edit-conversation`) | 共有 | `src/shared/ipc.ts` | 足す |
| `scheduled_tasks` に `edit_conversation_id` の列を足す → scheduled_tasks | 共有 | `src/shared/db/schema.ts` | 足す |
| 会話の AI への追加の指示 (編集の会話の 1 文) | ドメイン | `src/runner/modules/schedule/domain/edit-conversation.ts` | 作る |
| 編集の会話の 1 文の単体テスト | テスト | `src/runner/modules/schedule/domain/edit-conversation.test.ts` | 作る |
| 編集の会話の紐付けの読み書き、会話を消したときの解除、残っていない紐付けの読み出し → scheduled_tasks | インフラ (Repository) | `src/runner/modules/schedule/adapter/schedule-repository.ts` | 足す |
| 会話の作成と紐付け、作成の本文の `edit_conversation_id` の検査と紐付け、会話を消したときの解除と起動時の修復、`schedule_create` で作ったタスクの編集の会話の設定 | ユースケース | `src/runner/modules/schedule/usecase/schedule-service.ts` | 足す |
| 通常会話の作成の口を、タスクの更新を同じ取引で書けるように広げる | ユースケース | `src/runner/modules/conversation/usecase/start.ts` | 足す |
| 編集の会話では、システムプロンプトの記録を使わず要求ごとに作り直す | ユースケース | `src/runner/modules/conversation/usecase/run-options.ts` | 足す |
| `StoredTask` に `editConversationId` を足す | 共有 | `src/shared/schedule/task.ts` | 足す |
| システムプロンプトの追記に編集の会話の 1 文を足す | 組み立て | `src/runner/app.ts` | 足す |
| ランナーの口のルーティング | アダプター | `src/runner/modules/schedule/adapter/ipc-routes.ts` | 足す |
| 画面のサーバーの口と、会話からタスクを引く読み出し | アダプター | `src/server/modules/schedule/adapter/http.ts`、`src/server/modules/schedule/adapter/repository.ts` | 足す |
| 編集の会話の API の呼び出し | UI | `src/front/lib/schedule/api.ts` | 足す |
| 詳細の 2 列の並び (PC) | UI | `src/front/pages/schedule/schedule-detail-page.tsx` | 足す |
| 左の列に置く会話の部品 (会話の窓の Buffer と入力欄を描く) | UI | `src/front/components/schedule/EditConversation.tsx` | 作る |
| 会話の部品のテスト | テスト | `src/front/components/schedule/EditConversation.test.tsx` | 作る |
| 会話の窓を埋め込むための、主のウィンドウの分割とは別の窓の登録、入力欄の描画、フォーカスとキーの受け方 | UI | `src/front/buffer/Buffer.tsx`、`src/front/buffer/controller.ts`、`src/front/buffer/page-keys.ts`、`src/front/buffer/Layout.tsx`、`src/front/buffer/PromptEditor.tsx` | 足す |
| 会話の session と services を詳細と新規作成のページへ渡す | UI | `src/front/desktop.tsx`、`src/front/lib/conversation/workspace.tsx` | 足す |
| 新規作成の画面の 2 列の並び、`chat` の URL、タスクができたかの確認 | UI | `src/front/pages/schedule/schedule-detail-page.tsx`、`src/front/desktop.tsx` | 足す |
| 会話の画面の `schedule_new=1` をルートのクエリから読み、タスクの詳細への置き換え | UI | `src/front/pages/conversation/ConversationPage.tsx`、`src/front/phone/screens/ConversationScreen.tsx`、`src/front/desktop.tsx` | 足す |
| スマホの詳細と新規作成の画面のボタンと会話の画面への遷移 | UI | `src/front/phone/screens/ScheduleScreens.tsx` | 足す |
| 詳細と新規作成の画面の会話の欄とボタンのテスト | テスト | `src/front/pages/schedule/schedule-page.test.tsx`、`src/front/phone/screens/ScheduleScreens.test.tsx` | 足す |
| 結合と API のテスト | テスト | `src/runner/modules/schedule/schedule-integration.test.ts`、`src/server/modules/schedule/adapter/schedule-routes.test.ts` | 足す |
| テーブルと索引の一覧のテスト | テスト | `src/shared/db/schema.test.ts` | 足す |
| 紐付けの解除のテストと、会話の削除で編集の会話の紐付けを外すテスト | テスト | `src/runner/modules/conversation/adapter/cleanup-conversations.integration.test.ts`、`src/server/modules/conversation/adapter/lifecycle-http.test.ts` | 足す |
| E2E の台本と流れ | テスト | `e2e/schedule.spec.ts`、`e2e/agent-scripts/conversation.json` | 足す |
| 文書 (編集の会話の文、紐付けの 4 つ目、会話の画面の `schedule_new`) | 文書 | `docs/design/features/scheduled-tasks.md`、`docs/design/features/conversation.md`、`docs/design/features/phone.md`、`docs/design/features/inbox.md`、`docs/design/features/switcher.md`、`docs/design/features/conversation-lifecycle.md` | 足す |
| 画面の見本 (PC とスマホ) | 文書 | `docs/design/UI_SKETCH.html` | 足す |

マイグレーションは `DESIGN.md`「開発・検証コマンド」のマイグレーションの生成で `src/shared/db/migrations` の下に足す。

## エッジケースの決定

1. 空・最小データ: 編集の会話がまだ無いタスクでは、詳細に「会話を始める」のボタンを出す。会話がまだ 1 件も発言が無いときは、通常の新しい会話と同じく入力欄が開いて Insert モードになる。タスクが 0 件でも一覧と新規作成の画面は使える
2. 上限・境界値: 編集の会話は 1 つのタスクに 1 つで、会話の作成の要求を何回送っても 1 つだけ作る。会話の件数と発言の件数に新しい上限は設けない (通常の会話と同じく自動削除の対象になる)。会話の題名は 1〜100 文字なので、「<題名> の編集」が 100 文字を超えるときは、タスクの題名の先頭 96 文字に「 の編集」を付ける
3. エラー時に利用者へ見えるもの: API は `DESIGN.md`「横断規約 > エラー応答」の形で返し、画面は `message` を出す。会話の作成に失敗したときは、設定の欄とタスクを変えず、ボタンの近くに理由を出す。プロジェクトの登録が解除されているときは「配達先のプロジェクトの登録が解除されています。」と出す。会話の AI の失敗は通常の会話の失敗の表示に従う
4. 並行操作・二重実行: 会話の作成と紐付けは定期タスクの列で 1 つの取引で行い、残っている会話があればそれを返す。会話の削除と紐付けの作成が重なったときは、列で順に処理し、先に会話が消えていれば残っていない会話を紐付けない。会話の AI と画面の保存が重なったときは、`expected_revision` の照合で後から届いた方が 409 になり、何も書かない
5. 再表示時の整合: 詳細と新規作成の画面は、`schedule_changed` でタスクを読み直す。設定の欄は表示のあいだは新しい値に変わり、編集中のときは既存の競合の表示になる。新規作成の画面は URL の `chat` で会話を読み直す。新規作成の画面で会話を始めているときと、会話の画面に `schedule_new=1` が付いているときは、`GET /api/schedule/conversations/:id/task` で結び付いたタスクを確かめる
6. 表示の寿命: 広い画面の左の列の「会話を始める」は、編集の会話が無いときだけ出る。編集の会話が削除されたら、詳細の画面は「会話を始める」に戻る。狭い画面とスマホの「AI と編集する」と、新規作成の画面の「AI と話して作る」は、会話の有無にかかわらず出る (会話が無ければ作ってから開く)。タスクの詳細の画面を開き直すと、編集の会話は残っていれば左の列に出る。会話の画面に付けた `schedule_new=1` は、タスクの詳細に置き換わると消える
7. 送る前のデータ: 会話の入力欄の書きかけと、会話の画面の状態は、通常の会話の規則に従う。設定の欄の書きかけは、画面を移ると捨てる (既存の規則と同じ)。新規作成の画面で会話を始めたあとに画面を離れると、設定の欄の書きかけは捨てるが、会話は残る
8. 状態の移り変わり: 設定の欄の状態は `features/scheduled-tasks.md`「タスクの編集の欄」の状態機械の表で決まる。会話の画面と入力欄の状態は `features/conversation.md` と `features/buffer-ui.md` で決まる。編集の会話の紐付けは「編集の会話の持ち方」の表で決まる
9. 自動で進むこと: 会話の AI は、開発者が頼んだときにだけタスクを変える (`features/app-guide.md`)。AI がタスクを変えると、画面は配信で自動で読み直す。会話の作成は自動で行わない (ボタンを押したときだけ作る)
10. 端末と画面をまたぐこと: タスクと編集の会話の紐付けはサーバーに 1 つだけ持ち、PC とスマホで同じに見える。会話は PC とスマホの両方の会話の一覧に並び、どちらの端末からも続きを話せる。AI がタスクを変えると、どの端末の詳細の画面も配信で更新される
11. 並びと数え方: 会話の一覧での並びは通常の会話と同じ。時計と印の件数は、結び付いた有効なタスクを数え、編集の会話も 1 件として数える。タスクの一覧の並びは変えない
12. 既存への波及:
    - タスクの形に `editConversationId` を足す。`features/scheduled-tasks.md`「タスクの持ち方」「API」と、既存の画面のテストの完全一致の期待値 (`src/front/pages/schedule/schedule-page.test.tsx`、`src/server/modules/schedule/adapter/schedule-routes.test.ts` など) を合わせる
    - `schedule_create` のツールで作ったタスクの `edit_conversation_id` を、呼んだ会話にする。`features/scheduled-tasks.md`「AI に渡すツール」と `src/runner/modules/schedule/adapter/schedule-tools.ts` の説明とテストを合わせる
    - 作成の本文に `edit_conversation_id` を足す (`features/scheduled-tasks.md`「POST /api/schedule/tasks」、`src/shared/schedule/api.ts`、`src/shared/schedule/task.ts` の `StoredTask`)。終了している会話は受け付けない
    - 編集の会話のシステムプロンプトを要求ごとに作り直す (`src/runner/modules/conversation/usecase/run-options.ts`、`features/runtime.md`「Claude Code の実行でタイムラインを渡す」の `snapshot: false` の記述、`features/stock-thread.md`「スレッドの AI への指示」)。`src/shared/db/schema.test.ts` の列の一覧に `edit_conversation_id` を足す
    - 会話の削除による紐付けの解除に、`edit_conversation_id` を空にすることを足す (`features/scheduled-tasks.md`「会話の削除による紐付けの解除」、`src/runner/modules/schedule/usecase/schedule-service.ts`、`src/server/modules/conversation/usecase/delete.ts`)
    - 結び付いたタスクの 4 つ目に編集の会話を足す。`features/scheduled-tasks.md`「会話の見出しの時計と印」、`features/inbox.md`、`features/switcher.md`、`features/conversation-lifecycle.md` と、件数を数える問い合わせ (`src/server/modules/inbox/adapter/inbox-repository.ts`、`src/server/modules/conversation/adapter/lifecycle-repository.ts`、`src/server/modules/conversation/adapter/repository.ts`) を合わせる
    - 会話の画面に `schedule_new=1` の扱いを足す (`features/conversation.md`、`features/phone.md`、`src/front/pages/conversation/ConversationPage.tsx`、`src/front/phone/screens/ConversationScreen.tsx`)
    - `features/agent.md`「エージェントとモデルの選び方」に、編集の会話は新しい会話と同じ規則 (プロジェクトの実効値) であることを足す (新しい行は足さない)
    - `features/runtime.md`「書くプロセスの分担」に `scheduled_tasks.edit_conversation_id` の書き手を足し、「画面のサーバーからランナーへの操作」に `/schedule/tasks/:id/edit-conversation` を足す
    - `DESIGN.md`「データスキーマ」の `scheduled_tasks` に `edit_conversation_id` を足して索引を付け、「トランザクション境界」に会話の作成と紐付けの行を足し、「API 一覧」に 2 つの口を足す
    - `features/phone.md`「画面ごとの操作」の定期タスクの詳細と作成の行に「AI と編集する」「AI と話して作る」を足す
    - `docs/design/OVERVIEW.md`「仕事の流れ」の定期タスクの文を、会話の画面で AI と話して直せることに合わせる

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-103）定期タスクの詳細と新規作成の画面 (PC とスマホ) の指示の欄は、入力した行に合わせて縦に伸び、画面の幅いっぱいに広がる。欄の見出しの右に文字数 (8,000 文字まで) を出す。欄の高さは PC で画面の高さの 6 割、スマホで 5 割までとし、それを超える分は欄の中でスクロールする | 単体 |
| （US-103）定期タスクの詳細のルールの画面で、PC の主のウィンドウが広いときは左に編集の会話、右に設定の欄が並び、会話は通常の会話の画面と同じ表示とキーで使える。狭いときとスマホでは、操作の行の下の「AI と編集する」のボタンで会話の画面を開き、戻ると設定の画面に戻る | 単体 |
| （US-103）編集の会話がまだ無いタスクで「会話を始める」を押すと、タスクのプロジェクトのディレクトリに題名が「<タスクの題名> の編集」の会話が作られ、会話の一覧にも並ぶ。題名が 100 文字を超えるときは、タスクの題名の先頭 96 文字に「 の編集」を付ける。会話の AI には、その会話がタスクの編集のための会話であることと、タスクの id がシステムプロンプトの追記で伝わる | 結合 |
| （US-103）編集の会話の AI が `schedule_edit` でタスクの項目を変えると、詳細の設定の欄は表示のあいだは新しい値に変わり、書き換えている途中なら既存の競合の表示になる | E2E |
| （US-103）編集の会話を削除すると、タスクの編集の会話の紐付けが外れ、詳細に「会話を始める」がまた出る。タスクを削除しても会話は残る | 結合 |
| （US-103）編集の会話の画面 (会話の一覧から開いたとき) の時計と印に、そのタスクが数えられる | 結合 |
| （US-103）新規作成の画面で会話を始めると、選んでいるプロジェクトのディレクトリに会話が作られ、プロジェクトの欄は変えられなくなる。作成画面の欄の値は AI に渡さない | 単体 |
| （US-103）新規作成の画面で会話の AI が `schedule_create` でタスクを作ると、その会話がタスクの編集の会話になり、画面は作ったタスクの詳細を開く | E2E |
| （US-103）新規作成の画面で会話を始めたあとに「作成する」を押すと、作ったタスクの編集の会話にその会話が紐付き、詳細の左の列に同じ会話が出る | 結合 |
| （US-103）編集の会話の AI と画面の保存が重なったときは、`expected_revision` の照合で後から届いた方が 409 になり、何も書かない | 結合 |
| （US-103）プロジェクトの登録が解除されているタスクでは編集の会話を作らず、理由を返す。会話の作成に失敗しても、タスクと設定の欄は変わらない | 結合 |
| （US-103）PC とスマホの定期タスクの詳細と新規作成の画面で、会話の欄と設定の欄がキーボードと読み上げで使える。スマホの「AI と編集する」と「AI と話して作る」のボタンは 44px 以上である | 単体 |

- 結合は本物の SQLite と、偽物の時計、Agent SDK の偽物で確かめる。偽物の台本で、会話の AI に `schedule_view` と `schedule_edit` と `schedule_create` を呼ばせ、受けた引数を確かめる
- 単体は、編集の会話の 1 文の組み立て、会話の部品、画面の並びとボタンを確かめる
- E2E は、偽物の AI の台本で、詳細の画面の会話から `schedule_edit` でタスクが変わる流れと、新規作成の画面の会話から `schedule_create` でタスクを作り、詳細が開く流れを通す

E2E 対象動線: （US-103）編集の会話の AI が `schedule_edit` でタスクの項目を変えると、詳細の設定の欄は表示のあいだは新しい値に変わり、書き換えている途中なら既存の競合の表示になる

E2E 対象動線: （US-103）新規作成の画面で会話の AI が `schedule_create` でタスクを作ると、その会話がタスクの編集の会話になり、画面は作ったタスクの詳細を開く
