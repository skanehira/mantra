# worktree を裏で作る

- 種別: 機能設計書
- 対象 UC: UC-002 (docs/design/USECASES.md)

## 何を作るか

会話を始めるときに新しい worktree を作り終えるのを待たず、会話の画面をすぐに開き、worktree を作っているあいだに書いた指示を預かり、作り終わったら AI に届ける機能である。

**使う人**: 開発者

**流れ**:

1. 会話を始めるモーダル (PC) または会話を始める画面 (スマホ) で「worktree を作って始める」を選ぶ
2. worktree の名前と場所を確保すると、会話の画面が開く。本文には worktree を作成中であることと経過が出る
3. 作成が終わる前に指示を書いて送ると、届く前の指示として預けられる
4. 作成が終わると、預けた指示が書いた順にまとめて AI に届き、AI が作業を始める
5. 作成に失敗したときは、本文に失敗の理由と「worktree を作り直す」の行が出る。預けた指示は残る

**主な決まり**:

- worktree の作成は会話の画面を出したあとに裏で行い、会話を始める操作は名前と場所を確保できた時点で返る
- 作成中と失敗のあいだに送った指示は預け、作成が終わるまで AI に届けない。作成が終わったら書いた順に 1 通にまとめて届ける
- 作成中は、その会話を完了にする操作と取り下げる操作と削除する操作を断る
- 作成に失敗しても会話と預けた指示は残し、「worktree を作り直す」で作り直せる
- AI が作る会話と設計から実装への引き渡しと定期タスクの配達の worktree は、今までどおり作成が終わってから会話を始める

## 部品と設計手法

本書を変える設計が触る部品だけを挙げる。

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 会話を始めてから worktree を作り終えるまでの順 | シーケンス, 不変条件 | 状態機械: 画面の操作ごとに移り変わる状態は持たず、順序と途中の失敗の扱いだけを決める |
| 作成中と失敗のあいだの会話への操作の結果 | デシジョンテーブル | 状態機械: 結果は準備の状態と操作の種類の組み合わせで決まり、操作で状態が移るのは作り直しと作成の終わりだけである |
| 作成に失敗したときの作り直し | シーケンス | 状態機械: 失敗から作成中へ移る 1 回の操作と、途中の worktree を片付ける順だけを決める |
| 会話の画面の進み具合と失敗の表示 | なし | 状態機械: 表示は会話の状態の準備の値から描くたびに決まり、画面が状態を持たない |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 性能 | `performance.md`「いつ選ぶか」「よくある手段と考慮すべきこと」の「非同期処理とバックグラウンドの処理」「検証の手順」 | worktree の作成に時間がかかっても、会話を始める操作の応答を待たせず、会話の画面をすぐに開ける | 非同期処理とバックグラウンドの処理 (会話を作ってから worktree の作成を裏で行い、準備の状態を `worktree_preparations` に持つ) | 利用者を待たせる処理を応答から外せるか、処理の状態をどこに持つか、失敗と再試行、二重に実行しないか、終了の前に失われないか | 条件: 一時の git リポジトリに、チェックアウトのあと 3 秒待つ post-checkout フックを置く。本番に近いビルド (`vp build` の成果物) の画面のサーバーと、偽物のランナーを同時数 1 で動かす。手順: ウォームアップ 1 回のあと、`POST /api/conversations` に `workspace.kind` が `new_worktree` の要求を 5 回送り、応答が返るまでの時間と、応答の直後の `GET /api/conversations/:id` の `worktreePreparation.state`、作成完了までの時間を測る。計測は `vp build && CI=1 vp test --run src/server/modules/conversation/adapter/worktree-preparation-performance.integration.test.ts` で行う。合格の基準: 5 回とも、応答が返った時点で `worktreePreparation.state` が `preparing` で、応答が返るまでの時間が作成完了までの時間 (少なくとも 3 秒のフックの待ち) より短い。目標値は設けない (開発者の判断) |
| アクセシビリティ | 未整備 (一般の手順で書く) | 作成中と失敗の表示、作り直しの操作を、キーボードと読み上げで確かめられる | 進み具合を `role="status"` の行にし、経過は `aria-live="off"` にする。失敗は待ちの色と `role="alert"` で出す。作り直しはメニューの行にして Enter で実行する | 色だけで伝えない、動く印は読み上げない、進み具合の文と経過を分ける | 条件: PC とスマホの会話の画面で作成中の状態と失敗の状態を描く。手順: `CI=1 vp test --run src/front/pages/conversation/ConversationPage.test.tsx src/front/phone/screens/ConversationScreen.test.tsx`。合格の基準: 作成中の段階の行が `role="status"` で、失敗の文が `role="alert"` で、作り直しの行がキーボードだけで選んで実行できる |
| 同時実行・二重実行 | `concurrency.md`「いつ選ぶか」「よくある手段と考慮すべきこと」「検証の手順」 | 作成中に送った指示が worktree の完成前に AI へ届かず、作り直しを 2 回押しても worktree を 2 つ作らず、作成中に会話を完了にすることも取り下げることも削除することもできず、終了した会話に配達しない | 状態を 1 か所で決める (`worktree_preparations` の 1 行)、単一飛行 (会話ごとに 1 つの作成だけを行う)、排他のロック (worktree の共有排他)、冪等な操作と再試行 (状態を条件にした作り直しと `worktree_id` の一意の索引)、会話ごとの直列処理、TLA+ のモデル検査 | ロックの取る順と循環、取れないときの待ち、状態を写さないこと、途中で落ちたときの後始末、送る・完了にする・取り下げる・削除する・作り直す・作成が終わる・再起動するの順序の入れ替わり | 条件: `docs/design/verification/worktree-preparation/WorktreePreparation.tla` を TLC で検査する。状態は準備 (`none` / `preparing` / `ready` / `failed`)、終了したか、消したか、預けた指示の数 (0〜2)、届けた指示の数 (0〜2)、作り直しを始めたときの状態 (`none` / `failed` / `preparing`)、動いている作成の数 (0〜2。正しい設計では 1 までしか取れない) とする。完了にする・取り下げる・削除・作り直しは、検査と書き込みを 1 つのアクションにし、間に別のアクションが入らないようにする。手順: `docs/design/verification/worktree-preparation/README.md` のコマンドで `full.cfg` と、守りたい仕組みを 1 つずつ外した `deliver.cfg` (準備中に届ける)・`close.cfg` (準備中に完了にする)・`retry.cfg` (作り直しで作成を二重に始める)・`closedeliver.cfg` (終了した会話に届ける) を流す。合格の基準: `full.cfg` で `NoDeliverBeforeReady`・`NoDeliverAfterClose`・`NoCloseWhilePreparing`・`SingleCreation`・`RetryOnlyFromFailed`・`QueueNotLost` と `NoDeadlock` が成り立ち、`deliver.cfg` で `NoDeliverBeforeReady`、`close.cfg` で `NoCloseWhilePreparing`、`retry.cfg` で `SingleCreation`、`closedeliver.cfg` で `NoDeliverAfterClose` がそれぞれ成り立たない。`QueueNotLost` は、消した会話を除き、預けた指示が配達されるか取り消されるまで残ることを表す。あわせて `CI=1 vp test --run src/server/modules/workspace/usecase/worktree-preparation.test.ts src/server/modules/conversation/adapter/worktree-preparation.integration.test.ts` を流し、作成中に送った指示とストックの指示が届かず預けられる、作成が終わると 1 回だけ届く、作り直しを同時に 2 回送っても作成が 1 回だけ始まる、作成中の完了にする操作と取り下げる操作と削除する操作が 409 で断られる、共有排他を取れないときとプロジェクトの解除で作成が始まらない・止まる、終了した会話には配達しないことを確かめる |
| 外部依存・障害 | 未整備 (一般の手順で書く) | git の取得やフックが失敗しても、会話と預けた指示を失わず、作り直せる | 失敗を `worktree_preparations` に記録して会話に出す、作り直しの操作、画面のサーバーの再起動で準備中の行を失敗にする、取得の 5 秒の上限と手元の既定ブランチへの切り替え | 失敗の理由を利用者に見せる、預けた指示を残す、途中の worktree を照合して片付ける、取得の失敗と作成の失敗を分ける | 条件: 偽物の git で (1) 取得を失敗させ、(2) `git worktree add` とフックを失敗させ、(3) 作成中に画面のサーバーを起動し直す。手順: `CI=1 vp test --run src/server/modules/conversation/adapter/worktree-preparation.integration.test.ts`。合格の基準: (1) は状態が `ready` になり注意の文が残り、預けた指示が届く。(2)(3) は会話が残って失敗の理由が出て、預けた指示が残り、作り直すと作成が始まる |

当てはまらないと確認した特性:
- セキュリティ (外部からの入力や認証・権限を変えない。worktree の名前の検査は `features/worktree-terminal.md`「作る場所と名前」のままである)
- データ量・境界 (`worktree_preparations` は会話ごとに 1 行だけで、件数の多いデータを扱わない)

## 入出力と振る舞い

### この機能の前提

- worktree の置き場所、名前、ブランチ、起点、削除は `features/worktree-terminal.md`「作る場所と名前」「消す」に従う
- 会話の作成、モーダル、指示の預かりと配達、空の会話の案内は `features/conversation.md` に従い、本書は worktree を裏で作る分の規則を足す
- 預けた指示の配達は `features/conversation.md`「指示を届ける規則」と同じ規則を使い、作成が終わったときに自動で届ける
- 画面のサーバーとランナーの分担、配信の `changed` は `features/runtime.md`「書くプロセスの分担」「配信」に従う。worktree を作るのは画面のサーバーである (`features/worktree-terminal.md`「この機能の前提」)
- AI が作る会話と設計から実装への引き渡しの worktree は、今までどおり同期で作り、会話を始める (`features/conversation-creation.md`「作成と配達の順」、`features/design-implementation.md`「作成と配達の順」)。定期タスクの配達で新しい会話を作るときの worktree も同じく同期で作る (`features/scheduled-tasks.md`「新しい会話の作成と最初の指示の配達」)
- エラーの形とコードは `DESIGN.md`「横断規約 > エラー応答」に従う
- スケッチは `pc-conv--worktree-preparing`、`pc-conv--worktree-preparing-queued`、`pc-conv--worktree-failed`、`pc-home--worktree-preparing`、`pc-home--worktree-failed`、`phone-chat--worktree-preparing`、`phone-chat--worktree-failed` である

### 会話を始めてから worktree を作り終えるまで

1. 開発者が PC の「会話を始める」モーダルかスマホの会話を始める画面で「worktree を作って始める」を選ぶ
2. 画面のサーバーは、プロジェクトが登録されていることと worktree の名前を確かめ、worktree の名前、パス、ブランチを `worktrees` に予約する。この時点では `git fetch` も `git worktree add` も実行しない。名前とブランチの規則は `features/worktree-terminal.md`「作る場所と名前」に従い、予約するときに `branch_created` を決める。新しいブランチを作るときは真にし、名前を指定して、同じ名前のブランチがどの worktree でも開かれていなければ、そのブランチを使うものとして偽にする。パスが既にある、ほかの worktree が開いているブランチと同じ、または自動の名前を変えても空かないときは、名前を指定していなければ次の自動の名前を使い、指定していれば 409 を返す。予約のあと、worktree の共有排他を取得する。新しい id なので通常は取れるが、別のプロセスが同じ id の排他を持つとき (同時の作り直しなど) は予約の `worktrees` の行の `removed_at` に時刻を入れて取り下げ、409 を返す
3. 画面のサーバーは、ランナーに会話を作らせる。会話の `cwd` は予約した worktree のパス、`worktree_id` は予約した worktree の id、題名は「新しい会話」とする。ランナーは、この会話を作るときは作業場所の共有排他とディレクトリの存在の確認 (`withValidWorkspace`) を通さない。排他は画面のサーバーが持っている。ランナーは会話の行と `worktree_preparations` の行 (状態 `preparing`、段階 `starting`、始めた時刻、`finishedAt` と `notice` は空) を同じ取引で保存し、会話の id を返す。`worktree_preparations.worktree_id` の一意の索引に当たる行がすでにあれば、新しく作らず、その行の会話の id を返す。このとき AI は動かさない。応答が届かないときは、同じ `worktree_id` で 1 回だけ送り直す。送り直しても応答が届かないときは、共有 DB の `worktree_preparations` を `worktree_id` で読み、行があればその会話を作成済みとして扱い、その id を返す。行が無ければ、共有排他を外し、予約の `worktrees` の行の `removed_at` に時刻を入れて取り下げ、エラーを返す
4. 画面のサーバーは 201 で会話を返す。応答の会話の `worktree` は予約した名前とブランチを持ち、`notice` は `null` である。画面はモーダルを閉じ、会話の画面を開く。画面のサーバーは `inbox` の `changed` (`project_ids` 付き) と、会話の `changed` (`workspace`) を配る。一覧・ツリー・ボードは `inbox` の `changed` で会話が並んだことを知り、その会話を開いている画面は `conversation:<id>` の `changed` で読み直す
5. 画面のサーバーは、応答を返したあとに裏で worktree を作る。`worktree_preparations` の段階を `fetching` (ブランチを新しく作るときだけ)、`creating`、`verifying` の順に進め、進めるたびに `changed` (`workspace`) と `inbox` の `changed` (`project_ids` 付き) を配る
   - `fetching`: `git fetch origin <既定ブランチ>` を行い、取得できたら `origin/<既定ブランチ>` を起点にする。取得は 5 秒で打ち切り、失敗するか 5 秒を超えたら手元の既定ブランチを起点にして、注意の文「GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました」を残す。既存のブランチで作るときは `fetching` を飛ばす
   - `creating`: `git worktree add` を行い、リポジトリのフック (post-checkout など) もここで動く
   - `verifying`: 作った worktree が予約のパスとブランチにあり、HEAD が起点のコミットと同じであることを確かめる
6. 作成が終わったら、画面のサーバーは `worktree_preparations` の状態を `ready`、段階を空、終わった時刻と注意の文を書き、共有排他を外し、`changed` (`workspace`) と `inbox` の `changed` (`project_ids` 付き) を配る。続けて、預けた指示があればランナーに届けさせる。ランナーは会話ごとの直列処理の中で、会話が終了していないこと、終了の予約が無いこと、準備の行が `ready` のままであることを確かめ、満たさなければ配達せず 409 を返す。満たせば預けた指示を書いた順に 1 通にまとめて届き、AI を始める。終了した会話では預けた指示を残す (続きを送ったときに既存の規則で届く)。預けた指示が無ければ、会話は指示待ちのままになる
7. 作成に失敗したら、画面のサーバーは共有排他を持ったまま、途中の worktree とブランチを予約と照合して片付ける。予約と照合でき、ほかの会話が使っていないときだけ消し、照合できないときは残して場所を失敗の理由に添える。片付けた結果を確定してから、状態を `failed` に、失敗の理由を `error` に、終わった時刻を書き、共有排他を外し、`changed` (`workspace`) と `inbox` の `changed` (`project_ids` 付き) を配る。預けた指示は残す

- 手順 5 のあいだに開発者が指示を送ったら、ランナーは預かり、AI には届けない (下の「作成中と失敗のあいだの操作」)
- 手順 6 で預けた指示を届ける前に別のタブが新しい指示を送ったときは、ランナーの会話ごとの直列処理が順に処理する。先に届くか後に届くかで 1 通の内容が変わるが、二重には届かない
- 手順 6 でランナーにつながらず預けた指示を届けられないときは、状態を `ready` のままにし、預けた指示を残す。画面には「届く前の指示を送る」の行が出るので、開発者が送るか、次の指示を送るときに届く
- 同じ名前の worktree かブランチがほかの操作で使われたときは、`git worktree add` の衝突で失敗し、状態を `failed` にする
- 画面のサーバーが作成の途中で終了したときは、終了の合図で動いている git とその子のプロセスを止め、状態を `failed` にして理由を残す。起動したときに状態が `preparing` の行が残っていれば、起動のときに `failed` にして「worktree の作成が中断されました。作り直してください」と書く
- プロジェクトの登録を解除したときは、そのプロジェクトの作成中の worktree を止め、状態を `failed` にして「プロジェクトの登録が解除されました」と書き、途中の worktree を片付ける

決定: 作成の状態を `worktree_preparations` の 1 行で持ち、画面のサーバーとランナーが同じ行を読む
理由: 会話の `run_state` は AI の状態を表すので、worktree の作成中を混ぜると、一覧の通知や利用枠の自動の再開など既存の判定に影響する。別の行にすれば、会話の状態を変えずに準備の段階と失敗の理由を持てる
採らなかった案: `conversations.run_state` に作成中の状態を足す (会話の状態を読むすべての判定に例外が増える)。画面のサーバーのメモリだけに持つ (ほかのタブと端末から見えず、再起動で失われる)

### 不変条件

次の約束を守る。崩れうる操作と、守る場所を並べる。

- 会話ごとに `worktree_preparations` の行は 1 つ: 会話の作成と同じ取引で足し、主キー `conversation_id` で重複を断る
- 準備の行の `worktree_id` は 1 つ: ランナーが会話を作るときに一意の索引で重複を断り、同じ依頼の再送では既存の会話を返す
- 会話の `cwd` と `worktree_id` は予約した worktree を指す: 予約のあと会話を作る取引で決め、失敗して作り直すあいだも変えない
- 会話ごとに作成は 1 つだけ: 画面のサーバーの実行の管理と、状態を条件にした更新で守る
- 作成中は会話を完了・取り下げ・削除しない: 完了・取り下げ・削除の書き込みと同じ取引で準備の行が `preparing` でないことを確かめ、`preparing` なら 409 にして何も書かない。残っているものの確かめも入口で検査する。完了・取り下げ・削除・作り直しは会話ごとの同じ直列処理で行う
- 作成中と失敗のあいだに預けた指示は、作成が終わるまで届けない: ランナーの送信、ストックの送信、配達の入口で検査する
- 終了した会話に配達しない: 作成が終わったときの自動の配達は、ランナーの会話ごとの直列処理の中で会話が終了していないことと準備の行が `ready` のままであることを確かめる

### 作成中と失敗のあいだの操作

状態が `preparing` か `failed` のときの操作の結果を、次の表で決める。状態が `ready` のときと準備の行が無いときは、今までどおりである。

| 状態 | 操作 | 結果 |
| --- | --- | --- |
| `preparing` | 指示を送る (通常、割り込み、ストックの指示を送る) | 預ける。応答は 202 で `result` は `queued`、ストックの送信は `delivery` は `queued`。AI には届けない |
| `preparing` | ストックの質問を送る (スレッドを作る) | 断る (409、「worktree を作成中です。作成が終わってから使えます。」) |
| `preparing` | 届く前の指示を送る (本文も画像もストックも無い送信) | 断る (409、「worktree を作成中です。作成が終わってから送れます。」) |
| `preparing` | 届く前の指示を直す、取り消す | できる。今までどおり |
| `preparing` | 完了にする | 断る (409、「worktree を作成中です。作成が終わってから完了にしてください」) |
| `preparing` | 取り下げる | 断る (409、「worktree を作成中です。作成が終わってから取り下げてください」) |
| `preparing` | 削除する | 断る (409、「worktree を作成中です。作成が終わってから削除してください。」) |
| `preparing` | worktree を作り直す | 断る (409、「worktree を作成中です。」) |
| `preparing` | 止める、再開する、スレッドを分岐する | 断る (409。AI が動いておらず、worktree の準備が終わっていないため) |
| `preparing` | 題名を変える、エージェントと接続先とモデルを変える、手動でステータスを変える、ストックに入れる、画像を添える、書きかけを保存する | できる。今までどおり |
| `preparing` | ファイル、検索、変更箇所、ターミナル、スキルの候補を開く | 断る (409、「worktree を作成中です。作成が終わってから使えます。」) |
| `failed` | 指示を送る (通常、割り込み、ストックの指示を送る) | 預ける。応答は 202 で `result` は `queued`、ストックの送信は `delivery` は `queued`。AI には届けない |
| `failed` | ストックの質問を送る (スレッドを作る) | 断る (409、「worktree を作成できませんでした。作り直してから使えます。」) |
| `failed` | 届く前の指示を送る (本文も画像もストックも無い送信) | 断る (409、「worktree を作成できませんでした。作り直してから送れます。」) |
| `failed` | 届く前の指示を直す、取り消す | できる。今までどおり |
| `failed` | 完了にする・取り下げる | できる。worktree を消せたかどうかにかかわらず準備の行を消し、予約と途中の worktree は `features/worktree-terminal.md`「消す」の規則で片付ける。終了したあと続きを送ると普通の会話として扱う (予約が片付いていれば、消した worktree を作り直す既存の規則で作り直す) |
| `failed` | 削除する | できる。準備の行は外部キーで消え、予約と途中の worktree は `features/worktree-terminal.md`「消す」の規則で片付ける |
| `failed` | worktree を作り直す | 受け付ける (下の「失敗したときの作り直し」) |
| `failed` | 止める、再開する、スレッドを分岐する | 断る (409。AI が動いておらず、worktree の準備が終わっていないため) |
| `failed` | 題名を変える、エージェントと接続先とモデルを変える、手動でステータスを変える、ストックに入れる、画像を添える、書きかけを保存する | できる。今までどおり |
| `failed` | ファイル、検索、変更箇所、ターミナル、スキルの候補を開く | 断る (409、「worktree を作成できませんでした。作り直してから使えます。」) |

- 画面は、状態が `preparing` か `failed` のとき、届く前の指示を送る行と「今すぐ送る」のボタンを出さない。サーバーでも同じ操作を断る
- 状態が `ready` の会話を完了・取り下げにしたときも、終了の操作と同じ取引で準備の行を消す。準備の行は終了した会話に残さない
- 状態が `preparing` か `failed` のとき、ストックの指示の送信は今までどおりストックを `sent` にし、`queued_instructions.stock_item_id` に元のストックを入れて預ける。ストックの質問の送信はスレッドを作るので断る
- 完了・取り下げの操作と削除の操作を受けたとき、状態が `preparing` なら、画面は確認を出さずにメッセージを出す。`GET /api/conversations/:id/remaining` も 409 を返す (メッセージは「worktree を作成中です。作成が終わってから完了か取り下げをしてください。」)
- 作成中と失敗のあいだも、書きかけの入力と画像の保存は今までどおり使える。スキルとファイルの候補は読み込まず、`/` や `@` を打ったときは理由をメッセージで出す。サーバーも 409 を返す

### 進み具合と注意

会話の状態を読む API の `worktreePreparation` に、準備の状態を入れる。

```json
{ "state": "preparing", "phase": "creating", "startedAt": 1764136000000, "finishedAt": null, "error": null, "notice": null }
```

- `state` は `preparing` / `ready` / `failed`、`phase` は `starting` / `fetching` / `creating` / `verifying` / null、`error` は失敗の理由、`notice` は取得の失敗の注意の文、`finishedAt` は作成が終わったか失敗した時刻である
- 作成中の本文には、作業中の表示と同じ位置 (最後の行のすぐ下、届く前の指示の行より上) に、次の 2 行を出す
  - 1 行目: 動く印と「worktree を作成しています… (<経過>)」。経過は始めた時刻から数え、書き方は `features/work-monitor.md`「作業中の会話の表示」の番の経過と同じである
  - 2 行目 (`role="status"`): 段階の文。`starting` は「worktree を用意しています」、`fetching` は「既定ブランチを取得しています」、`creating` は「チェックアウトとリポジトリのフックを実行しています」、`verifying` は「作った worktree を確かめています」とする
- 失敗したときは、次の 2 行を出す
  - 失敗の文 (待ちの色、`role="alert"`): 「worktree を作成できませんでした: <理由>」。理由は git の出力の最初のエラー行を 1 行で出す。長い文は折り返す
  - メニューの行: 「worktree を作り直す」。Enter (スマホはタップ) で作り直しの要求を送る
- 状態が `ready` で `notice` があるときは、会話の記録が 1 件も無いあいだ、本文の末尾に注意の行を出す。預けた指示が届くか、最初の指示を送ると消える。定期タスクの配達で始めた会話では、記録があっても、会話を完了・取り下げ・削除するまで本文の末尾に出す (`features/scheduled-tasks.md`「配達先」)
- 定期タスクの配達で取得に失敗したときは、ランナーが会話と同じ取引で状態 `ready`、段階は空、`notice` に注意の文、`startedAt` と `finishedAt` に配達の時刻を入れた行を保存する (`features/scheduled-tasks.md`「配達先」)
- 一覧のカードの状況の欄は、状態が `preparing` のとき「worktree を作成中」、`failed` のとき「worktree を作成できませんでした」とする。失敗の理由はカードの `statusDetail` に 120 字で切って入れ、カードの説明 (`title`) と読み上げの名前に使う。カードのカラムと記号は空の会話と同じ (要対応の指示待ち) にする。手動でステータスを設定した会話では、そのステータスのカラムと記号を優先する

### 失敗したときの作り直し

1. 開発者が失敗の行で「worktree を作り直す」を選ぶ。画面は `POST /api/conversations/:id/worktree/retry` を送る
2. 画面のサーバーは、会話が終了していないこと、プロジェクトが登録されていること、準備の行があり状態が `failed` であることを確かめる。条件に合わなければ 409 を返す。作成中なら「worktree を作成中です。」、作成済みなら「worktree は作成済みです。」、終了しているなら「終了した会話では worktree を作り直せません。」、解除済みのプロジェクトなら「プロジェクトの登録が解除されています。」、準備の行が無いなら「worktree を作成する会話ではありません。」とする
3. 画面のサーバーは、状態を `failed` から `preparing` に条件付きで書き、段階を `starting`、失敗の理由と `finishedAt` と `notice` を空、始めた時刻を今にする。2 回同時に送られても、状態を変えられるのは 1 つだけである
4. 共有排他を取得する。前回の途中の worktree とブランチを予約と照合して片付ける。片付けは共有排他を持ったまま行う。排他を取れないときと片付けられないときは、状態を `failed` に戻し、段階を空、終わった時刻を今にして理由を残す。場所を添えた理由で 409 を返す
5. 202 で `{ "result": "started" }` を返し、`changed` (`workspace`) と `inbox` の `changed` (`project_ids` 付き) を配る。画面の本文は作成中の表示に戻る。裏で「会話を始めてから worktree を作り終えるまで」の手順 5 からを繰り返す。預けた指示は残り、作成が終わったら届く

- 作り直しは、失敗の原因が git の取得やフックの失敗のときに、同じ予約の名前、パス、ブランチで作り直す。予約の行は失敗しても消さないため、会話の `cwd` と `worktree_id` は変わらない
- 片付けるときは、予約のパスとブランチに一致し、ほかの会話が使っていない worktree だけを `git worktree remove --force` で消し、アプリが作ったブランチ (`branch_created` が真) は `git update-ref -d` で消す。予約が既存のブランチを使ったときは、ブランチを消さない

決定: 失敗しても予約の行を残し、作り直しは同じ名前と場所で行う
理由: 会話の `cwd` と `worktree_id` を変えずに作り直せる。画面のサーバーが名を選び直す処理と、会話の作業ディレクトリを書き換える処理を増やさずに済む
採らなかった案: 失敗したら予約を消し、作り直しのたびに新しい名前の worktree を作る (会話の `cwd` と `worktree_id` を書き換える口が要る。一覧の候補にも古い名前が残る)

### 画面の表示

| 操作・出来事 | PC | スマホ |
| --- | --- | --- |
| 「worktree を作って始める」を選ぶ | モーダルが閉じ、会話の画面がすぐに開く。本文に作成中の行と経過が出て、入力欄が開いて Insert モードになる | 会話の画面に置き換わり、本文に作成中の行と経過が出る。入力欄にフォーカスが置かれる |
| 作成中に指示を送る | 送った指示が届く前の指示の行に並ぶ。作成が終わると行が消え、あなたの発言になって AI に届く | 同じ。届いていない指示の枠に並び、作成中は「今すぐ送る」を出さない |
| 作成が終わる | 作成中の行が消える。預けた指示があれば AI の作業中の表示に替わり、無ければ空の会話の案内に戻る | 同じ |
| 作成に失敗する | 失敗の文と「worktree を作り直す」の行が出る。預けた指示は残る | 同じ。作り直しの行をタップする |
| 失敗の行で作り直す | 作成中の行に戻り、経過が出る | 同じ |
| 作成中に完了にする・取り下げる・削除する | 確認を出さず、メッセージ「worktree を作成中です。作成が終わってから完了にしてください」「…取り下げてください」「…削除してください」を出す | メッセージを出す |
| 既定ブランチを取得できなかった | 作成が終わったあと、記録がまだ無いあいだ本文に注意の行を出す | 同じ |

- 作成中の空の会話の案内は、PC では入力欄が開いているときは「指示を書いて送ると、作成が終わってから AI が始めます。」、閉じているときは「<開くキー> で指示を書いて送ると、作成が終わってから AI が始めます。」とする。開くキーの扱いは `features/conversation.md`「会話を開いたときの入力欄」に従う。スマホでは「指示を書いて送ると、作成が終わってから AI が始めます。入力欄の左の + で、画像を添えられます。」とする
- スマホの会話の画面では、作成中の 2 行を本文の末尾 (届いていない指示の行より上) に出し、失敗の文と「worktree を作り直す」の行も同じ位置に出す。上の帯の下の文は、作成中は「worktree を作成中」、失敗は「worktree を作成できませんでした」とする

## API

### POST /api/conversations

会話を始める。`workspace.kind` が `new_worktree` のときは、worktree の名前と場所を予約して会話を作り、作成が終わるのを待たずに 201 を返す。

- 201: `{ "conversation": <会話の状態>, "notice": null }`。`kind` は `chat`、`run_state` は `idle`。`conversation.worktree` は予約した名前とブランチを持つ。`workspace.kind` が `new_worktree` のときの作成の進み具合は、`GET /api/conversations/:id` の `worktreePreparation` で返す
- 404 `not_found`: プロジェクトか worktree が無い。登録を解除したプロジェクトも含む
- 409 `conflict`: worktree の名前かブランチが重なった。共有排他を取得できない
- 500 `worktree_failed`: 予約のための git の操作に失敗した (Git のリポジトリでない、worktree の一覧を読めないなど)。`message` に git の失敗の要約を入れる
- 予約に失敗したときは会話を作らず、モーダルとスマホの作成画面は今までどおりその場でエラーのメッセージを出す

### GET /api/conversations/:id

会話の状態を返す。応答に `worktreePreparation` を足す。形は「進み具合と注意」に従い、準備の行が無い会話では `null` にする。`changed` の `parts` に `workspace` を足し、作成の段階、終わり、失敗、作り直しで配る。

### POST /api/conversations/:id/worktree/retry

失敗した worktree の作成をやり直す。入力は無い (空のオブジェクトを送る)。

- 202: `{ "result": "started" }`
- 404 `not_found`: 会話が無い
- 409 `conflict`: 状態が `failed` でない、終了した会話、解除済みのプロジェクト、途中の worktree を照合できない。`message` に理由を入れる

### そのほかの API の扱い

- `POST /api/conversations/:id/messages`: 状態が `preparing` か `failed` のとき、本文か画像かストックがある指示は今までどおり 202 で `result` を `queued` にして返す。本文も画像もストックも無い送信は 409 を返す
- `POST /api/conversations/:id/stock/send`: 状態が `preparing` か `failed` のとき、ストックの指示は今までどおり 202 で `delivery` を `queued` にして返し、ストックを `sent` にする。ストックの質問を送るときは 409 を返す
- `POST /api/conversations/:id/complete`、`POST /api/conversations/:id/withdraw`、`DELETE /api/conversations/:id`、`GET /api/conversations/:id/remaining`: 状態が `preparing` のとき 409 を返す
- `GET /api/conversations/:id/files`、`/files/content`、`/files/image`、`/files/open`、`/search`、`/changes`、`/directory`、`/commands`、`POST /api/terminals`: 状態が `preparing` か `failed` のとき 409 を返す
- `POST /api/conversations/:id/resume`、`/stop` は、状態が `preparing` か `failed` のとき 409 を返す。スレッドの分岐 (ランナーの操作) も 409 を返す
- `GET /api/projects/:id/worktrees`: 状態が `preparing` か `failed` の worktree を一覧に出さない。スマホの「既存の worktree」の候補にも出ない
- `POST /api/conversations` の `workspace.kind` が `worktree` で、状態が `preparing` か `failed` の worktree の id を指定したときは 404 `not_found` を返す

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 準備の状態と段階の型、進み具合と失敗の文の組み立て (入出力を持たない関数) | 共有 | `src/shared/workspace/worktree-preparation.ts` | 作る |
| `worktree_preparations` テーブルの定義とマイグレーション → worktree_preparations | 共有 | `src/shared/db/schema.ts` | 足す |
| 会話の状態の応答に `worktreePreparation` を足す | 共有 | `src/shared/conversation/api.ts` | 足す |
| `changed` の `parts` に `workspace` を足す | 共有 | `src/shared/ws.ts`、`src/shared/ipc.ts` | 足す |
| 画面のサーバーからランナーへ、worktree を作成中であることを渡す | 共有 | `src/shared/ipc.ts` | 足す |
| 会話を始めるときに worktree を予約し、会話を作ったあとに裏の作成を始める → conversations, worktrees, worktree_preparations | ユースケース | `src/server/modules/conversation/usecase/start-conversation.ts` | 足す |
| worktree の名前と場所の予約と、予約どおりの worktree を作る処理に分ける → worktrees | ユースケース | `src/server/modules/workspace/usecase/create-worktree.ts` | 足す |
| worktree を裏で作る (段階の更新、取得、作成、確認、失敗のときの片付け、終わったときの配達の呼び出し、作り直し) → worktree_preparations, worktrees | ユースケース | `src/server/modules/workspace/usecase/worktree-preparation.ts` | 作る |
| 会話ごとの作成の実行、中止、プロジェクトの解除での中止、起動時の失敗への付け替え、終了時の停止 | インフラ | `src/server/modules/workspace/adapter/worktree-preparation-runner.ts` | 作る |
| worktree_preparations の読み書き (状態と段階の更新、準備中の一覧、起動時の走査、終了したときの削除) | インフラ (Repository) | `src/server/modules/workspace/adapter/worktree-preparation-repository.ts` | 作る |
| 失敗した worktree とブランチを照合して消すための、強制の削除とブランチの削除 | インフラ | `src/shared/workspace/git-cli.ts`、`src/shared/workspace/git-types.ts` | 足す |
| 会話を始める API の応答、作り直す API、状態を読む API への `worktreePreparation` の追加 | API ハンドラ | `src/server/modules/conversation/adapter/http.ts`、`src/server/modules/conversation/adapter/repository.ts` | 足す |
| worktree を予約して会話を作り、裏の作成を始める口 | アダプター | `src/server/modules/conversation/adapter/worktrees.ts`、`src/server/modules/conversation/domain/ports.ts` | 足す |
| 作成中の会話の完了・取り下げ・削除の操作と残っているものの確かめを断り、完了・取り下げにするときに準備の行を同じ取引で消す。完了・取り下げ・削除・作り直しを会話ごとの同じ直列処理で行う | ユースケース | `src/server/modules/conversation/usecase/complete.ts`、`src/server/modules/conversation/usecase/withdraw.ts`、`src/server/modules/conversation/usecase/delete.ts`、`src/server/modules/conversation/usecase/get-remaining.ts`、`src/server/modules/conversation/domain/lifecycle.ts` | 足す |
| 準備中と失敗の worktree を一覧から外す | ユースケース | `src/server/modules/workspace/usecase/list-worktrees.ts` | 足す |
| 準備中と失敗の会話で、ファイル、検索、変更箇所、ディレクトリ、スキルの候補、ターミナルを断る | ユースケースとアダプター | `src/shared/workspace/workspace-context.ts`、`src/server/modules/workspace/adapter/repository.ts`、`src/server/modules/workspace/adapter/terminal-location.ts`、`src/server/modules/conversation/adapter/http.ts` | 足す |
| プロジェクトの解除で、そのプロジェクトの作成中の worktree を止める | ユースケース | `src/server/modules/workspace/usecase/unregister-project.ts` | 足す |
| 一覧のカードの状況の欄に作成中と失敗を出し、失敗の理由をカードの説明に入れる | 共有、インフラ、ユースケース、UI | `src/shared/inbox/schema.ts`、`src/server/modules/inbox/adapter/inbox-repository.ts`、`src/server/modules/inbox/domain/ports.ts`、`src/server/modules/inbox/usecase/refresh-row.ts`、`src/front/components/board/inbox-board.tsx` | 足す |
| 会話の作成で、worktree を作成中のときは作業場所の共有排他とディレクトリの確認を通さず、会話の行と worktree_preparations の行を同じ取引で保存する。同じ worktree_id の依頼が再送されたら既存の会話を返す | 共有のスキーマ、ユースケース、インフラ | `src/shared/ipc.ts`、`src/runner/modules/conversation/usecase/start.ts`、`src/runner/modules/conversation/domain/conversation-store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts` | 足す |
| 準備中と失敗のあいだは、指示とストックの指示を預け、本文も画像もストックも無い送信と届く前の指示を送る操作とストックの質問の送信を断る。配達の前に会話が終了していないことと準備が `ready` のままであることを確かめる | ユースケース | `src/runner/modules/conversation/usecase/send.ts`、`src/runner/modules/conversation/usecase/deliver-queue.ts`、`src/runner/modules/stock/usecase/send-stock.ts` | 足す |
| 作成の実行の組み立て、起動時の準備中の行の失敗への付け替え、終了時の停止、`workspace` の配信 | 組み立て | `src/server/app.ts`、`src/server/runtime.ts`、`src/server/main.ts`、`src/server/dev.ts`、`src/server/ws-hub.ts` | 足す |
| 画面の会話の本文に、作成中の進み具合と経過、失敗の文、注意の行を出し (定期タスクの配達で始めた会話でも出す)、作成中と失敗のあいだはスキルとファイルの候補を読み込まない | UI | `src/front/lib/conversation/work-monitor.tsx`、`src/front/lib/conversation/session.ts`、`src/front/lib/conversation/completion.ts` | 足す |
| 作り直しの操作と API の呼び出し | UI | `src/front/lib/conversation/actions.ts`、`src/front/lib/conversation/api.ts`、`src/front/lib/conversation/types.ts` | 足す |
| スマホの会話の画面に、作成中の進み具合、失敗の文、作り直しの行、取得の注意の行を出し (定期タスクの配達で始めた会話でも出す)、作成中は「今すぐ送る」を出さない | UI | `src/front/phone/screens/ConversationScreen.tsx` | 足す |
| UI スケッチの作成中と失敗の画面 (PC とスマホ) と一覧のカード | 文書 | `docs/design/UI_SKETCH.html` | 足す |
| 準備中の会話のユースケースと結合のテスト、性能の計測、TLA+ のモデル | テスト、文書 | `src/server/modules/workspace/usecase/worktree-preparation.test.ts`、`src/server/modules/conversation/adapter/worktree-preparation.integration.test.ts`、`src/server/modules/conversation/adapter/worktree-preparation-performance.integration.test.ts`、`docs/design/verification/worktree-preparation/WorktreePreparation.tla`、`docs/design/verification/worktree-preparation/README.md` | 作る |
| 既存の会話の開始と画面のテストと E2E の遅いフック | テスト | `src/server/modules/conversation/adapter/workspace.test.ts`、`src/server/modules/conversation/adapter/http.test.ts`、`src/server/modules/conversation/adapter/lifecycle-worktree.test.ts`、`src/server/modules/workspace/adapter/worktree-routes.test.ts`、`src/front/components/conversation/ConversationStart.test.tsx`、`src/front/phone/screens/CreateScreens.test.tsx`、`src/front/pages/conversation/ConversationPage.test.tsx`、`src/front/phone/screens/ConversationScreen.test.tsx`、`e2e/conversation.spec.ts`、`e2e/conversation-agent.spec.ts` | 足す |

マイグレーションは `DESIGN.md`「開発・検証コマンド」のマイグレーションの生成で `src/shared/db/migrations` の下に足す。

## エッジケースの決定

1. 空・最小データ: 名前を指定しないときは自動の名前を使う。預けた指示が 1 件も無いまま作成が終わると、普通の空の会話になる。作成中に 1 文字の指示を預けられる。準備の行が無い会話は今までどおりに動く
2. 上限・境界値: worktree の名前の規則は `features/worktree-terminal.md`「作る場所と名前」に従う。預けた指示の件数と文字数に新しい上限は設けない (既存の指示の上限に従う)。失敗の理由は git の出力の最初のエラー行を 1 行にし、長い文は折り返す。カードの説明は 120 字で切る
3. エラー時に利用者へ見えるもの: 予約に失敗したときは会話を作らず、モーダルと作成画面に理由を出す。裏の作成に失敗したときは会話を残し、失敗の文と作り直しの行を会話に出し、一覧のカードにも失敗を出す。通知は出さない (一覧の要対応に残るため)。照合できない worktree を残したときは、失敗の理由に場所を添える。預けた指示は残す。ランナーにつながらず預けた指示を届けられないときは `ready` のまま残し、画面から送れる
4. 並行操作・二重実行: 会話ごとに作成は 1 つだけ行う。作り直しは状態を条件にした更新で 1 つだけ通す。作成中に送った指示は預け、作成が終わったときの配達と会話ごとの直列処理で順に扱う。作成中の完了にする・取り下げる、削除、作り直し、届く前の指示を送る、ファイルとターミナル、スレッドの分岐は断る。共有排他を取得できないときは作成を始めない。会話の作成の応答が届かないときは同じ `worktree_id` で 1 回だけ送り直し、`worktree_id` の一意の索引で会話と準備の行が 2 つにならないようにする。プロジェクトの解除では、そのプロジェクトの作成中のものを止める
5. 再表示時の整合: 作成中の段階、失敗の理由、注意の文は `worktree_preparations` と `conversations` から読み直す。一覧・ツリー・ボードは `inbox` の `changed` (`project_ids` 付き) で、会話を開いている画面は `conversation:<id>` の `changed` (`workspace`) で読み直す。配信が途切れた端末も開き直すと最新になる。画面のサーバーの再起動で準備中だった行は失敗に変わる
6. 表示の寿命: 作成中の行は状態が `ready` か `failed` になると消える。失敗の文と作り直しの行は、作り直しを始めるか会話を終了するか削除するまで残る。注意の行は会話の記録が 1 件も無いあいだだけ出る (定期タスクの配達で始めた会話では、会話を完了・取り下げ・削除するまで出す)。カードの状況の欄は準備の状態に従う。メッセージ行の寿命は `features/notices.md` に従う
7. 送る前のデータ: 作成中も書きかけの入力は会話ごとに 1 つサーバーに残る。送った指示と画像は預ける。作成に失敗しても預けた指示と画像は残る。作成中の会話は完了にも取り下げにもできず、削除もできないので、作成の途中で預けた指示が消えることは無い
8. 状態の移り変わり: `worktree_preparations` の状態は `preparing` から `ready` か `failed` へ、`failed` から `preparing` へ (作り直し) 移る。`ready` と `failed` からは、`failed` から `preparing` への作り直しを除き移らない。定期タスクの配達で取得に失敗したときは、会話の作成と同じ取引で状態 `ready` の行を足す (作り直しの対象にしない)。会話を終了すると行を消し、削除すると外部キーで消える。作り直しは、終了していない会話で行があり状態が `failed` のときだけ受け付ける
9. 自動で進むこと: 作成は会話を始めたときと作り直しを頼んだときだけ始まる。再起動で準備中だったものを自動で再開しない (失敗にする)。作成が終わったときに預けた指示を届けるのは 1 回だけである。開発者が何もしなくても、預けた指示があると AI が始まる。予約のあとランナーを呼ぶ前に画面のサーバーが落ちたときは、会話も準備の行も無い `worktrees` の予約の行だけが残る。一覧には出ず、次の自動の名前はその名前を避ける。起動時の片付けはしない (既知の残骸)
10. 端末と画面をまたぐこと: 状態はサーバーに 1 つだけ持ち、PC とスマホで同じに見える。作成中に別の端末で開いても、作成中の表示と預けた指示が同じに見える。作成が終わると、どの端末でも預けた指示が届いた表示になる。画面を開いていない間も、作成と配達は続く
11. 並びと数え方: 会話は worktree を作る前から一覧と統計で通常の会話として 1 件に数える。作成中と失敗の会話は、手動でステータスを設定していなければ要対応の指示待ちに置き、状況の欄を作成中か失敗にする。手動でステータスを設定していれば、そのカラムと記号を優先する。経過は始めた時刻から数える。預けた指示は書いた順で、配達は 1 通にまとめる
12. 既存への波及:
    - `POST /api/conversations` の `new_worktree` の応答が作成の完了を待たずに返り、`notice` を載せなくなる。取得の失敗の注意は、作成が終わったあとに会話の本文へ出す。`features/notices.md`「メッセージを返すサーバーの文」と `features/phone.md`「会話を始める」の注意の扱いを直す
    - 会話を始めるモーダルとスマホの作成画面が応答を待つのは、名前の確保と会話の作成のあいだだけになる。`features/conversation.md`「会話を始めるモーダル」の「worktree の作成に数秒かかっても」の記述を直す
    - 会話の空の案内、一覧のカードの状況の欄、指示を届ける規則、完了・取り下げ・削除の断り、ファイルとターミナルの断りを足す。`features/conversation.md`、`features/conversation-lifecycle.md`、`features/inbox.md`、`features/phone.md`、`features/worktree-terminal.md` を合わせる
    - `features/runtime.md`「書くプロセスの分担」に `worktree_preparations` の行を足し、`worktrees` の行の作成に画面のサーバーの予約を加える。`features/worktree-terminal.md`「作る場所と名前」の「会話を始めるときに worktree を作る」の記述を、取得の注意を応答に載せない形に直す
    - `docs/design/DESIGN.md`「データスキーマ」に `worktree_preparations` を足し、外部キーと「トランザクション境界」に `worktree_preparations` の行を足し、「API 一覧」に作り直しの API を足す。`docs/design/OVERVIEW.md`「機能の一覧」に本書を足す
    - 次の記述も合わせて直す。`features/conversation.md`「エッジケースの決定」3 の「worktree を作れなかったときは会話を作らず」は予約できないときに限る。同書「会話を始めるモーダル」と `features/notices.md`「出さない知らせ」の「worktree <名前> を作り、その中で会話を始めました」は「worktree <名前> を作り始め、その中で会話を始めました」にする。`features/worktree-terminal.md`「エッジケースの決定」3 と「テスト方針」の「会話を始めるときに worktree を作れないと、失敗した理由が表示される」は、名前を確保できないときの行にする。`features/phone.md`「会話を始める」の応答表から注意の文を外す。`docs/design/USECASES.md` の UC-013 の「会話を始めるときに worktree を作れないと、失敗した理由が表示される」は「名前を確保できないと」に直す
    - `src/server/modules/conversation/adapter/workspace.test.ts` は、`POST /api/conversations` の応答が `preparing` で返り、作成が終わってから指示が届くことを確かめる形に直す。`src/server/modules/conversation/adapter/http.test.ts` の会話の状態の比較に `worktreePreparation` を足す。`src/front/components/conversation/ConversationStart.test.tsx` と `src/front/phone/screens/CreateScreens.test.tsx` は、応答がすぐ返る前提に直す。`src/server/modules/workspace/adapter/worktree-routes.test.ts` は、準備中と失敗の worktree が一覧に出ないことを足す。`e2e/conversation.spec.ts` の worktree を作って会話を始める流れは、画面がすぐ開くことと、作成中に送った指示が作成の終わりに届くことを確かめる形にする。`src/server/modules/conversation/adapter/lifecycle-worktree.test.ts` の `start` のヘルパーは、`worktreePreparation.state` が `ready` になるまで待つか、テストの意図に合わせてプロジェクトのディレクトリや既存の worktree を使う形に直す。`e2e/conversation-agent.spec.ts` の API で `new_worktree` の会話を作ってすぐ送る手順も、準備の完了を待つ必要がないか確かめる

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-065）worktree を作って会話を始めると、worktree の作成を待たずに会話の画面が開き、作成中であることと経過が表示される。作成中に送った指示は預けられ、作成が終わると AI に届いて作業が始まる | E2E |
| （US-065）worktree を作成しているあいだは、その会話を完了にする操作と取り下げる操作と削除する操作が断られ、理由が表示される | 結合 |
| （US-065）worktree の作成に失敗すると、会話に失敗の理由と「worktree を作り直す」の行が出て、預けた指示は残る。作り直すと worktree が作られ、預けた指示が AI に届く | 結合 |
| （US-065）既定ブランチを取得できずに手元から worktree を作ったときは、作成が終わったあとに注意の文が表示される | 結合 |
| （US-065）worktree を作成しているあいだに会話の画面を開き直しても、作成中の表示と預けた指示が残る | 結合 |

- 結合は、本物の SQLite と、作成を途中で止められる偽物の git、Agent SDK の偽物で確かめる。画面のサーバーとランナーを本物のままつなぎ、作成の応答が完了を待たないこと、作成中に送った指示が預けられ、作成を終わらせるとランナーが届けて AI の実行が開くことを確かめる。失敗、作り直し、完了にする・取り下げる、削除、再起動は偽物の git と画面のサーバーの起動の口で作る
- E2E は、テストの中で git のリポジトリに遅い post-checkout フックを置き、一覧から Space n で worktree を作って会話を始め、画面がすぐ開いて作成中の表示が出ること、作成中に指示を書いて送ると預けられること、フックが終わると AI に届いて発言が出ることを通す

E2E 対象動線: （US-065）worktree を作って会話を始めると、worktree の作成を待たずに会話の画面が開き、作成中であることと経過が表示される。作成中に送った指示は預けられ、作成が終わると AI に届いて作業が始まる
