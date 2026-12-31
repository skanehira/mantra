# 画面のサーバーとランナーの土台

- 種別: 機能設計書
- 対象 UC: なし (タスク説明から起こした)

## 何を作るか

AI を動かすランナーと画面のサーバーを別々に動かし、AI の出力を保存して画面へ届ける土台を作る。

**使う人**: 開発者 (画面を通して間接に使う)。ほかの機能を実装する AI は、この土台の上に会話の機能を作る。

**流れ**:

1. 本番の起動のコマンドを実行すると、画面のサーバーとランナーが別々に起動し、どちらか先に起動した方がデータベースの形を最新にする
2. 開発者が画面で操作すると、画面のサーバーがランナーへ操作を頼む
3. ランナーが Claude Code または Codex を動かし、発言・ツールの実行・差分・質問・番の終わりを 1 件ずつ記録に保存する
4. ランナーは、どの会話が変わったかを画面のサーバーに知らせる
5. 画面のサーバーは記録を読み、その会話を開いている画面へ届ける

**主な決まり**:

- 画面のサーバーを入れ替えても、ランナーの AI は止まらない。入れ替えたあと、画面は続きから受け取る (BR-069)
- 会話の記録を書くのはランナーだけで、1 つの会話を動かすのは同時に 1 つだけである
- 画面は、つなぎ直したときに、最後に受け取った番号の続きから記録を受け取る。途切れが長いときは読み直す
- ランナーが再起動すると、作業中だった会話は止まった扱いになり、指示を送るまで動かない
- 利用枠切れで止まった会話は、枠が戻る時刻の 1 分後に自動で再開する。時刻が分からないときは 15 分ごとに試す
- 作業中に届いた指示は、AI の番が正常に終わってから 1 通にまとめて届ける。止めたときと失敗したときは届けずに残す。割り込みで送った指示は、AI を止めてすぐに届ける
- テストでは台本どおりに出力を流す偽物を使う。実際の AI は呼び出さない

## 部品と設計手法

本書を変える設計が触る部品だけを挙げる。

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 主の応答とコンテキストの入力数 | シーケンス | 状態機械: 番の区切りは実行側が持つ。ここで決めるのは発言と使用量を対応させる順である |
| 会話の工程の列の書き手 (ランナーと画面のサーバー) | 不変条件 | 状態機械: 列の値の移り方は `features/conversation-stage.md`「AI が知らせる工程」が持つ。本書が守るのは、2 つのプロセスが書いても後の知らせを上書きしない約束だけである |
| 設計の完了と実装の指示の預け入れ・配達 | 契約 | 状態機械: 預け入れと配達は会話の実行状態に従う。預け入れの順と失敗は `features/design-implementation.md` が持つ |
| 新しい会話の作成の依頼と最初の指示、予約 | 契約 | 状態機械: 初回の配達も会話の実行状態に従う。作成の順と失敗は `features/conversation-creation.md` が持つ |
| 知らせ `conversation_parts` の `stage`・`pull_requests` と配信の `stage` | 契約 | シーケンス: 送る順は既存の `conversation_parts` と同じで、足すのは `parts` の値だけである |
| 知らせから `inbox` の `changed` と通知の再計算をするかの判定 | デシジョンテーブル | 状態機械: 出すかと再計算するかは、知らせの種類・記録の種類・`parts`・前に受けた `run_state` で決まる。覚えるのは会話ごとの最後の `run_state` だけである |
| 計画ツールを渡す実行と、催促・タイムラインの知らせ | 契約, シーケンス | 状態機械: 番の状態は実行が持ち、タイムラインの更新は保存を起点に知らせる |
| Claude Code のサブエージェントの利用量 | シーケンス, 不変条件 | 状態機械: 画面の状況は終了の記録から決まる。利用量については、SDK の記録を読む順と、各発言を 1 回だけ数える条件を決める |
| アプリの AI 呼び出しの利用量の記録 | 契約 | シーケンス: 呼び出しが返ってから 1 行を書くだけで、送り合う順が無い |
| AI の実行に渡す設定と会話の記録 | 契約 | 状態機械: 接続先とモデルの選び方は `features/agent.md`「エージェントとモデルの選び方」で決まる。ここでは呼び出しと保存の形式を定める |
| サブエージェントの起動を裏にするかの判定 | デシジョンテーブル | 状態機械: ツールの入力ごとに決まるだけで、状態を持たない。契約: 入出力のやりとりは `Agent` ツールの既存の形を使い、ここで決めるのは書き換える入力の条件だけである |
| 改善案の AI のセッションの最初の発言と `init` の順 | シーケンス | 状態機械: 決めるのはランナーとセッションが送り合う順と失敗時の扱いで、状態は開いた・最初の発言を送った・ターンが終わったの 3 つに収まる |
| 停止の操作で `stopTask` を呼ぶタスク | デシジョンテーブル | 状態機械: 止めるタスクは最後に受けた集合だけで決まり、状態を持たない |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 性能 | ハーネス `performance.md`「よくある手段と考慮すべきこと」「検証の手順」 | 一覧の通知の判定を、通知に関係しない知らせのたびに行わない | 通知の再計算を、通知に関係する `parts` の知らせのときだけ行う, 通知に関係しない `parts` でも `inbox` の `changed` は配る | 通知の記録と取り下げの結果を変えない。通知の判定を遅らせる合流をしない。`inbox` の `changed` の条件を変えない。回数を主の合格の基準にする (1 回の再計算の時間は `features/inbox.md`「特性と検証」の一覧の読み直しの検証で測る) | 条件: 本番のデータベース (678 会話・約 74 万イベント・1.5GB) の `sqlite3 ~/.local/share/mantra/mantra.db ".backup <複製のパス>"` で作った複製と、変更前のコミットの worktree。本番のデータとサーバーには書かない。本番と同じ Node.js で、リポジトリの実コードを Vite の変換で実行する (`CI=1 vp test --run`)。合格の基準は、この実行方式で測った値で判定する。手順: 変更前のコミットを `git worktree add --detach <一時パス> <変更前のコミット>` で取り出して `vp install` を流し、計測のテスト (`src/server/modules/inbox/adapter/notifications-performance.integration.test.ts`) を変更前の worktree の同じパスに写す。環境変数 `MANTRA_STORAGE_COPY` に複製のパスを渡し、変更前と変更後の worktree で交互に 5 回ずつ `CI=1 vp test --run src/server/modules/inbox/adapter/notifications-performance.integration.test.ts` を流す。テストは複製を実行ごとに一時ファイルへ写して使い、元の複製には書かない。写した複製にある終了していないチャット 1 件について、`conversation` の `user_message`、`conversation` の `turn_end`、`conversation_parts` の `status_line` の 3 つの知らせを `WsHub` に流す。前提として、その会話の `last_read_seq` を 0 にして未読の記録がある状態にし、会話の `run_state` は `working` から `idle` に変える。通知の再計算の回数は、一覧の読み込みの口の呼び出し回数で数える。合格: 変更後は 2 回 (変更前は 3 回)。写した複製で、通知の記録 (`notifications`) と照合用の記録 (`settings` の `inbox_notification_markers:*`) が、時計と ID を固定して変更前と一致する |
| 性能 | ハーネス `performance.md`「よくある手段と考慮すべきこと」「検証の手順」「達成できないとき」 | 会話を見ているあいだに届く既読の位置の保存が速く終わり、ほかの画面の一覧を読み直させない | 通知の再計算を既読の位置の保存のときは行わない, 一覧の行の区分が `working` のときは `inbox` の `changed` を配らない | 通知の記録と取り下げの結果を変えない。読んだ位置が進まない保存 (位置だけの保存) でも何も配らない。一覧の行の区分は一覧の行を組み立てるときと同じ判定を使い、その会話と子のスレッドの行の材料だけを読む (プロジェクト全体の会話や一覧のイベントの読み込みは読まない。文章の質問の判定で `conversation_events` を読むことがある)。通知の再計算を遅らせる合流をしない | 条件: 本番のデータベース (709 会話・約 78 万イベント・1.6GB) の `sqlite3 ~/.local/share/mantra/mantra.db ".backup <複製のパス>"` で作った複製と、変更前のコミットの worktree。本番のデータとサーバーには書かない。手順: 変更前のコミットを `git worktree add --detach <一時パス> <変更前のコミット>` で取り出して `vp install` と `vp build` を流し、計測のテスト (`src/server/modules/recap/adapter/read-performance.integration.test.ts`) を変更後の worktree に置く。環境変数 `MANTRA_STORAGE_COPY` に複製のパス、`MANTRA_STORAGE_BASELINE_DIR` に変更前の worktree のパスを渡し、`CI=1 vp test --run src/server/modules/recap/adapter/read-performance.integration.test.ts` を流す。テストは複製を一時ディレクトリに写し、変更前と変更後の worktree のビルド済みの画面のサーバーをそれぞれ起動する (既存の `storage-performance.integration.test.ts` と同じ形)。操作は、複製の mantra プロジェクト (558 会話) の実行中の会話への `POST /api/conversations/:id/read` で、サンプルごとに `last_read_seq` を 0 に戻して送る。ウォームアップ 1 回のあと、変更前と変更後のサーバーで交互に 5 回ずつ測り、計測値・中央値・95%tile を出力する。あわせて、`inbox` を購読した WS のクライアントを繋いだまま、区分が `working` の会話に `POST /read` を送ったときに `inbox` の `changed` が届かないこと、区分が `working` でない会話に送ったときに 1 件届くこと、通知の再計算の口が呼ばれないこと、位置だけの保存では何も届かないことを、テスト内の `WsHub` で確かめる。合格: 変更後の中央値が変更前の中央値の 50% 以下 (台帳の参考値は変更前 12.0〜15.3ms、変更後 2〜3ms の見込み)。通知の再計算の回数が 0。区分が `working` でない会話を読むと一覧の行の未読の印が true から false に変わり、スレッドを読むと親の会話の行のスレッドの回答の件数が変わる。達成できないときは、プレイブックの「達成できないとき」に従い 3 回まで直して再計測し、届かなければ目標を緩めるか設計を変えるかを開発者に聞く |
| 外部依存・障害 | 未整備 (一般の手順で書く) | 外部の SDK が `stopTask` を断っても、AI を止める操作は成功する | `stopTask` の対象を最後に受けた `background_tasks_changed` の集合のタスクに限り、`stopTask` の失敗をログに残して止める操作は成功にする | `Query.interrupt()` の失敗は止める操作の失敗にする。`stopTask` の失敗と分ける | 条件: 偽の SDK の `query` が `task_started` と、`ambient` が偽のタスクを含む `background_tasks_changed` を流し、`interrupt` が成功して `stopTask` が失敗する。もう 1 つは `interrupt` が失敗する。手順: `CI=1 vp test --run src/runner/modules/conversation/adapter/claude-agent-sdk.test.ts`。合格の基準: `interrupt()` が成功し、失敗がログに残る。`interrupt` が失敗するときは `interrupt()` が失敗する |

当てはまらないと確認した特性:
- セキュリティ (外部からの入力や認証・権限を扱わない)
- アクセシビリティ (画面とキーの割り当てを変えない)
- データ量・境界 (保存するデータを変えない)
- 同時実行・二重実行 (停止の操作は会話ごとにランナーが 1 列に処理する。前景のタスクには `stopTask` を呼ばず、背景のタスクを `Query.interrupt()` と `stopTask` の両方で止めても、`stopTask` の失敗を成功として扱うので、順序が入れ替わっても結果は変わらない)

## 入出力と振る舞い

### この機能の前提

- 本書は、プロセスの間のやりとり、会話の記録の種類と形、画面への配信、AI を包む Port、ランナーの再起動の機構、マイグレーション、ログの正本である
- 本書は、書くプロセスの分担、`gh` の実行器とその偽物の正本でもある
- 環境変数の値の形、既定の値、読むプロセス、起動を失敗させる条件は `features/operations.md`「環境変数」が正本である
- 再起動のときの規則そのものは DESIGN.md「横断規約 > ランナーの再起動」が正本で、本書はその実現の手順を書く
- 配信の 1 件の形と接続範囲は DESIGN.md「横断規約 > 配信」「横断規約 > 接続範囲」参照
- エラーの形とコードは DESIGN.md「横断規約 > エラー応答」参照
- 会話の画面での見せ方、指示の送り方の UI は `features/conversation.md` が持つ。本書は、その下で動く仕組みだけを持つ

### プロセスと起動

画面のサーバーとランナーは、同じリポジトリの別の入口から起動する。本番では `scripts/prod.mjs` が `.mantra-prod/dist` から起動する (`features/operations.md`「起動」)。どちらもデータのディレクトリ (`features/operations.md`「データの置き場所」) の同じ SQLite のファイルを開く。

| 項目 | 画面のサーバー | ランナー |
| --- | --- | --- |
| 入口 | `src/server/main.ts` | `src/runner/main.ts` |
| 待ち受け | 0.0.0.0 の `PORT` (HTTP と `/ws`) | Unix ドメインソケット `MANTRA_RUNNER_SOCKET` |
| 相手とのつながり | ランナーのソケットへ接続する側 | 接続を受ける側 |
| 落ちたとき | ランナーの AI は動き続ける (`vp run prod` では、ランナーも止めて終わる) | 画面のサーバーは API に 503 を返し続ける (`vp run prod` では、画面のサーバーも止めて終わる) |

ソケットのパスは環境変数 `MANTRA_RUNNER_SOCKET` で決め、権限は所有者だけの読み書き (0600) にする。macOS のソケットのパスは 104 バイト未満に限られる。パスが 103 バイトを超えたら、起動を失敗させて理由をログに出す。

ランナーは起動時に次の順で進む。

1. データ・状態・実行時のディレクトリ (`features/operations.md`「データの置き場所」) が無ければ作る
2. データベースを開き、マイグレーションを当てる (「マイグレーション」)
3. ソケットのファイルがあれば接続を試す。つながったらほかのランナーが動いているので、起動を失敗させる。つながらなければファイルを消す
4. 前回の起動で残った Claude Code の子プロセスを止める (「ランナーの再起動」)
5. 保存済みの Ollama Cloud の月枠と Fireworks の利用枠を消す。会話の状態を直し、マージの進み具合が残った行を直し、利用枠切れの会話のタイマーを張り直す (「ランナーの再起動」)
6. ソケットで待ち受けを始める
7. PR の確認を始める (`features/conversation-stage.md`「PR の確認」)

2 つ目のランナーを起動させないのは、同じ会話を 2 つのプロセスで動かさないためである (DESIGN.md「既知の制約」)。

ランナーは、終了の合図 (SIGTERM) を受けると、次の順で 20 秒以内に終わる。止め方を決めておくのは、復元と `vp run prod` の停止 (`features/operations.md`「起動」「復元」) がこの終わり方を前提にするためである。

1. ソケットの新しい操作を受け付けず、利用枠切れのタイマーと PR の確認を止める
2. 動いている AI をすべて止め (`interrupt`)、それまでに届いた出力を記録に保存する
3. 子プロセスが終わるのを待ち、データベースを閉じて終わる

- 止めたことで届く番の終わりは記録に書かず、止まった理由も判定しない。`run_state` も書き換えず、次の起動の「会話の状態を直す」が `stopped` (`restarted`) にする
- 復元のときに 20 秒で終わらなければ、`scripts/prod.mjs` が強制で止める (`features/operations.md`「復元」)。残った子プロセスは次の起動で止める

画面のサーバーは、起動時にデータベースを開いてマイグレーションを当て、API と `/ws` の待ち受けを始める。構成は FEASIBILITY.md「PoC 結果 > vite-plus-node-stack」の推奨アプローチに従う。

- `/ws` は、`ws` の `WebSocketServer({ noServer: true })` を包んだ upgrade の受け口を 1 つ作る。開発 (`vp dev`) では自作の Vite プラグインが `upgrade` でこれを呼び、本番では `serve()` の戻り値に同じ受け口を付ける
- データベースの接続、配信、ランナーとのつながりは、プロセスに 1 つのモジュール `src/server/runtime.ts` に置く。`vp dev` で HTTP ハンドラだけを再評価するときは、既存の接続を保つ。`src/server/runtime.ts` 自身か、同モジュールが import する依存を再評価するときは、開発サーバーを再起動する (DESIGN.md「既知の制約」)。

画面のサーバーは、ランナーのソケットに、つながるまで 1 秒ごとに接続を試す。

### 環境変数

ランナーに固有の変数の使い方を次に書く。変数の表は `features/operations.md`「環境変数」にある。

- `MANTRA_AGENT=fake` のとき、ランナーは Claude Code と Codex の両方に偽物を使い、`MANTRA_AGENT_SCRIPT` の台本を読む。台本の形は「偽物 (`ScriptedAgent`)」にある
- `MANTRA_GH` があると、両方のプロセスは `gh` の実行器を偽物にし、そのファイルを台本として読む。台本の形は「`gh` の偽物」にある
- 環境変数の読み取りと起動を失敗させる検査は、両方のプロセスが `src/shared/env.ts` で行う

### 書くプロセスの分担

書き手は列ごとに決め、1 つの列は原則として 1 つのプロセスだけが書く。行の状態で書き手が替わる列は、表の行を分ける。

| テーブル・列 | 書くプロセス | 理由 |
| --- | --- | --- |
| `conversations` の行の作成、`session_id`、`cwd`、`worktree_id`、`run_state`、`stop_reason`、`resets_at`、`last_seq`、`last_activity_at`、`title`、`title_edited_at`、`background_tasks`、`background_wait` | ランナー | 会話を始められないときに行を残さない。状態は AI の出力から決まる。`cwd` と `worktree_id` は、worktree の削除のときだけ画面のサーバーも書く (表の下の、2 つのプロセスが書く列) |
| `conversations` の `removed_worktree_id` | 画面のサーバー、ランナー | 画面のサーバーが worktree を消したときに入れ、ランナーが作り直したときに空にする (`features/worktree-terminal.md`「消した worktree を作り直す」) |
| `conversations` の `agent`、`api_provider`、`model_override` | ランナー | 会話の作成時と設定の変更時に書く。変更の記録と会話の値を同時に確定する (`features/agent.md`「会話の設定」) |
| `conversations` の `status_line` | ランナー | 会話の実行の知らせから決まる (`features/status-line.md`「値の持ち方」) |
| `conversations` の `stage`、`stage_changed_at`、`stage_manual` | ランナー、画面のサーバー | ランナーは AI の知らせ、設計の完了、マージの操作で書き (`features/conversation-stage.md`「AI が知らせる工程」、`features/merge-approval.md`)、完了・設計完了・取り下げ・ペンディングの会話に開発者の入力が届くと、`done`・`design_completed`・`withdrawn`・`pending` を条件に応答へ戻し、マージ承認の会話に開発者の入力が届くと `merge_approval` を条件に実装へ戻して、手動で設定した印を外す。画面のサーバーは、開発者が `:status` でステータスを変えたときと、完了・取り下げの操作で書く (表の下の、2 つのプロセスが書く列) |
| `conversation_merge_approvals` | ランナー、画面のサーバー | ランナーが AI の知らせとマージの操作 (進み具合・失敗・コンフリクト・`merge_failed_issues`) と開発者の入力で行を書き・消す。マージが済んだときは、記録と同じトランザクションで `cleanup_requested_at` に入れ、完了の会話に開発者の入力が届いて工程を `reply` に戻すときは、同じトランザクションで `cleanup_requested_at` を空にする。画面のサーバーは、手動のステータスを変えてマージ承認から離れるときと、完了・取り下げのときに行を消し、片付けの処理が終わったときに `cleanup_requested_at` を空にする (`features/merge-approval.md`、`features/worktree-terminal.md`「マージが済んだときの片付け」) |
| `conversation_merge_queue` | ランナー、画面のサーバー | ランナーが列に並べる操作、列の処理、衝突の記録、AI の知らせ (自動でマージし直す)、開発者の入力で行を書き・消す。画面のサーバーは、完了・取り下げのときと、手動のステータスを変えたとき (マージ承認から離れたときと衝突を解いている最中のとき) に行を消す (`features/merge-approval.md`) |
| `conversations` の `last_read_seq`、`last_position` | 画面のサーバー | 開発者の操作で決まる |
| `conversations` の `closed_at` | 画面のサーバー | スレッドを終える時刻としてだけ使う。チャットでは使わない (`features/stock-thread.md`「スレッドを終える」) |
| `conversation_events` | ランナー | 記録の `seq` を 1 か所で振る |
| `conversation_work` | ランナー | 会話の記録を保存するトランザクションで作業時間を書き、起動時に既存の会話の行を作る (`features/work-monitor.md`「作業の状況の求め方」) |
| `conversation_done_work` | 画面のサーバー、ランナー | 会話が終了したときに求めて書く。画面のサーバーは完了・取り下げのトランザクションの中で、ランナーは完了の合図のあとで書く (`features/inbox.md`「完了のカードの作業にかかった時間」) |
| `conversation_pull_requests` | ランナー | AI の PR の知らせと、`gh` で読んだ PR の状態 (`mergeable` を含む) を書く (`features/conversation-stage.md`「AI が知らせる PR」「PR の確認」) |
| `conversation_pr_merges` | ランナー、画面のサーバー | ランナーが PR を出して CI がパスしたらマージする操作の開始と再開、PR の確認ごとの状態の更新、完了、開発者の入力による更新と削除で行を書き・消す。画面のサーバーは、完了・取り下げのときと、手動のステータスを変えたときに消す。開発者の入力が届いたときは、ランナーが工程を戻すのと同じトランザクションで消す (`features/merge-approval.md`) |
| `conversation_stage_events` | ランナー、画面のサーバー | 会話の工程が変わったときに足す。画面のサーバーは、完了・取り下げの操作で工程を変えたときと、`:status` で手動のステータスを変えて求めた工程が変わったときに足す (`features/conversation-stage.md`「工程の移り変わりの記録」) |
| `timeline_entries`、`timeline_summaries` | ランナー | 記録の保存、分岐先の会話の作成、起動時の写しで書く (`features/work-monitor.md`「計画の持ち方」) |
| `timeline_reports` | ランナー | 報告の保存で書く (`features/work-monitor.md`「概要と定期レポートの生成」) |
| `task_categories` | ランナー | タスクの分類を書く (`features/stats.md`「分類の振り分け」) |
| `stats_tasks`、`stats_subagent_rounds`、`stats_conversations` | ランナー | 統計の集計の行と、会話ごとの集計の入力の指紋を書く (`features/stats.md`「統計の集計」) |
| `subagent_usage` | ランナー | Claude Code の子の利用量を回ごとに記録する (本書「サブエージェントの記録」) |
| `completion_usage` | ランナー | 単発の AI 呼び出しと改善案の AI のセッションで使ったプロバイダー、モデルとトークン数を書き、古い行を消す (本書「アプリの AI 呼び出しの利用量の記録」) |
| `settings` のキー `timeline_entries_copied` | ランナー | 起動時の計画の写しが済んだ印 (`features/work-monitor.md`「計画の持ち方」) |
| `settings` のキー `stats_aggregated_at` | ランナー | 統計を最後に集計した時刻 (`features/stats.md`「統計の集計」) |
| `timeline_imports` | アプリ外の移行作業を行う AI | 旧版のタイムラインの操作・報告・相談を一度だけ書く (`features/work-monitor.md`「旧版からの更新と会話の分岐」) |
| `queued_instructions` の追加 (`stock_item_id`、`origin`、`delivery_context` を含む) と、届けたときの削除 | ランナー | 預けるか届けるかは、ランナーだけが知る AI の状態で決まる。`origin` は `child_merged` か `command_stopped` か `schedule` か `implementation` のときだけ入れ、配達のときの `user_message` の origin に使う。`schedule` のときは `delivery_context` に `schedule` (`task_id`、`title`、`occurrence_at`) を持つ (`features/merge-approval.md`「元の会話への知らせ」、`features/background-commands.md`「コマンドを止めたあとの AI への知らせ」、`features/scheduled-tasks.md`「配達と管理の操作の順」、`features/design-implementation.md`「実装の指示を預ける」) |
| `queued_instructions` の編集と取り消し | 画面のサーバー | 開発者の操作。届けた行は残っていないので、409 になる |
| `pending_answers` の保存 (回答の文と画像の識別子) | 画面のサーバー | 開発者の操作 |
| `pending_answers` の削除、`questions` の `answered` | ランナー | 回答を送ったときと、会話の AI の設定変更を確定したときに書く。待ちの消えた選択式の質問は、回答以外の指示を届けて AI が次の応答を始めたときにも書く (BR-090、`features/conversation.md`) |
| `drafts` の通常の保存 | 画面のサーバー | 画面から受け取る (`features/conversation.md`「書きかけの入力と未送信」) |
| `image_blobs` と `conversation_images` の行 (貼り付けた画像、回答の画像、ストックの画像) | 画面のサーバー | 画面から受け取る。共有の保存処理 (`src/shared/images/store.ts`) を使う。同じ `(conversation_id, image_id)` の行は書き換えない (`features/conversation.md`「画像」) |
| `image_blobs` と `conversation_images` の行 (ツールの結果の画像) | ランナー | ツールの結果を記録するのはランナーだけである (「Agent SDK のメッセージからの写し方」)。画面のサーバーと同じ保存処理を使う |
| 取り消した指示を復帰させたときの `drafts` の更新 | ランナー | 指示の受付と同じ取引で書く (`features/conversation.md`「書きかけの入力と未送信」) |
| `stock_items` の行の追加、`text`、`images`、`state` (`stocked` と `cancelled` の行き来、届く前の指示の取り消しで `sent` から `stocked`) | 画面のサーバー | 開発者の操作 (`features/stock-thread.md`) |
| `stock_items` の `state` (`stocked` から `sent`)、`sent_at`、`sent_seq`、`thread_conversation_id` (送ったとき) | ランナー | 送ると届けるは、ランナーが会話ごとに 1 列で行う (`features/stock-thread.md`) |
| `settings` のキー `usage.rate_limit` | ランナー | Claude Code の利用枠のイベントから決まる (`features/project-settings.md`) |
| `settings` のキー `usage.windows`、`usage.windows.codex`、`usage.windows.ollama-cloud`、`usage.windows.fireworks` | ランナー | 利用量の問い合わせと利用枠のイベントから決まる (`features/status-line.md`「利用枠の取り方」) |
| `settings` のキー `runner-release:<会話の id>` | ランナー | 終了保存までの実行の予約 (`features/stock-thread.md`「終了の予約に使う内部の口」) |
| `settings` の `runner-stock-send:` で始まるキー | ランナー、画面のサーバー | ストック送信の受付結果と取消し (`features/stock-thread.md`「POST /api/conversations/:id/stock/send」) |
| `settings` のキー `conversation-usage-retired:<会話の id>` | 画面のサーバー | 終了で取り消した利用枠タイマーの記録番号 (「再開と利用枠の戻り」) |
| `settings` のキー `conversation-end-withdraw:<会話の id>` | 画面のサーバー | 終了のときに取り下げる未取り下げの通知 ID (`features/conversation-lifecycle.md`「完了にする」「取り下げる」) |
| `settings` のキー `backup_status` | ランナー | バックアップはランナーがとる (`features/operations.md`) |
| `settings` のキー `backup_retention_days` | 画面のサーバー | 開発者の操作で決まる (`features/operations.md`「PUT `/api/settings/backup`」) |
| `settings` のキー `conversation_events_storage_compacted` | ランナー | 起動時の記録の圧縮が済んだ印 (`features/storage.md`「起動時の記録の圧縮」) |
| `settings` のキー `improvement_enabled`、`personal_repository`、`personal_paths` | 画面のサーバー | 開発者の操作で決まる (`features/improvements.md`「改善の設定」) |
| `settings` のキー `improvement_state` | ランナー | 回はランナーが動かす (`features/lessons.md`「回」) |
| `lesson_scans`、`lesson_candidates`、`lesson_failures`、`lessons`、`improvements`、`improvement_lessons`、`improvement_items`、`improvement_comments`、`improvement_apply_runs`、`improvement_failure_messages`、`improvement_round_events`、`improvement_retry_items`、`improvement_events` | ランナー | 教訓を拾い、まとめ、改善案を作り、コメントに返信し、改善案の採用・却下を書き、まとめて反映し、失敗を AI と直す会話を進めるのはランナーである。改善案の AI のセッションの記録 (`improvement_items.session`・`improvement_apply_runs.session`) も書く。回のできごとと改善案のできごととやり直しの対象も書く (`features/improvements.md`「改善案の進捗の記録」、`features/lessons.md`「回」)。画面のサーバーは開発者の採用・却下・コメント・反映・失敗の会話・反映の回を閉じる操作をランナーの口へ渡す (`features/lessons.md`、`features/improvements.md`) |
| `settings` のキー `last_restore` | 復元の処理と、起動時の後始末 (`db.lock` の中) | 復元結果は置き換えの成否を記録する (`features/operations.md`「復元」) |
| `settings` のキー `restore_generation` | 復元の処理 (`db.lock` の中) | データベースの置き換えを識別する (`features/operations.md`「復元」) |
| `settings` の `inbox_notification_markers:` で始まるキー | 画面のサーバー | 待機中の通知の契機を再起動後も照合する (`features/inbox.md`「通知を出す条件」) |
| `settings` のキー `inbox_notification_sequence` | 画面のサーバー | 表示通知の最後の発行番号 (`features/inbox.md`「通知の文面」) |
| `settings` のほかのキー、`projects`、`workspaces` | 画面のサーバー | 開発者の操作 |
| `worktrees` の行の作成 (`origin = user`) | 画面のサーバー、ランナー | 画面のサーバーは開発者が作った worktree と、一覧で外から見つけた worktree、会話を始めるときに予約した worktree を登録する。ランナーは再作成、CLI の会話の引き継ぎ、AI が作る新しい会話の開始、定期タスクの配達での新しい会話の開始で登録する |
| `worktree_preparations` | 画面のサーバー、ランナー | ランナーが会話の作成と同じ取引で行を足す。定期タスクの配達で取得に失敗したときは、ランナーが会話と同じ取引で状態 `ready`・注意の文の行を足す。画面のサーバーが状態・段階・失敗の理由・注意の文を書き、作り直しと起動時の付け替えを行う (`features/worktree-preparation.md`、`features/scheduled-tasks.md`「配達先」) |
| `design_completions` | ランナー | 設計の完了と実装の指示の預け入れを承認ごとに記録する。設計の会話を削除したときは外部キーにより記録も消える |
| `conversation_creations` | ランナー | AI が新しい会話を作る依頼の予約、作った会話と元の会話の対応を記録する。元の会話を削除したときは外部キーにより対応も消え、作った会話を削除しても記録は残る (`features/conversation-creation.md`) |
| `scheduled_tasks`、`scheduled_task_deliveries`、`scheduled_task_involvements`、`scheduled_task_worktree_reservations` | ランナー | 定期タスクの管理の操作と配達と会話の削除による紐付けの解除を 1 つの列で行うのはランナーである。新しい会話を作る配達で使う worktree の予約も書く。画面のサーバーは読み取り、変更はランナーの口へ渡す (`features/scheduled-tasks.md`) |
| `scheduled_tasks.edit_conversation_id` | ランナー | 定期タスクの編集の会話の作成と紐付け、会話を消したときの解除と起動時の修復を書くのはランナーである。画面のサーバーは読み取り、変更はランナーの口へ渡す (`features/scheduled-task-chat.md`) |
| `worktrees.keep_after_conversation` | ランナー | CLI の会話から引き継ぐ worktree に付け、会話の確定と同時に書く (`features/conversation-resume.md`「CLI の会話を開く」) |
| `cli_session_imports` | ランナー、画面のサーバー | ランナーが試行と成功の記録を書く。画面のサーバーは、会話の削除と同時に対応行のリンクを外す |
| `conversations.codex_import_tools` | ランナー | Codex の引き継ぎとスレッドの分岐、エージェントの切り替えで書く (`features/agent.md`「アプリのツール」) |
| `worktrees` の `removed_at` | 画面のサーバー、ランナー | 書く場面は `features/worktree-terminal.md`「書くプロセス」に従う |
| `notifications`、`push_subscriptions` | 画面のサーバー | 通知と Web Push を出すのは画面のサーバーだけである (`features/inbox.md`) |
| 削除する会話とスレッドの、全テーブルの行と、参照の無くなった `image_blobs` の行 | 画面のサーバー、ランナー | 画面のサーバーは、ランナーが実行を手放したあとに消す。ランナーは、毎日 03:30 の自動削除で消す。`conversation_images` は外部キーで会話の行と同時に消え、`image_blobs` は参照の残らない行だけをコミットのあとに消す。画面のサーバーは消した会話の ID をランナーの口 `POST /schedule/detach` へ渡し、自動削除のときはランナーが消した ID を定期タスクの列へ直接渡して、定期タスクの紐付けを解除する (`features/conversation-lifecycle.md`、`features/scheduled-tasks.md`「会話の削除による紐付けの解除」) |

2 つのプロセスが同じ列やキーを書けるのは、次の箇所だけである。既存の行を更新するときは、元の値を条件に付け、後から書いた方が前の変化を上書きしないようにする。

- `stock_items` の `state` と `thread_conversation_id` (`features/stock-thread.md`)
- `settings` の `runner-stock-send:` で始まるキー。ランナーが受付結果を、画面のサーバーが残りの受付の取消しを書く
- `drafts` の `text`、`images`、`updated_at`、`updated_by`、`timeline_anchors`。ランナーは、取り消した指示の復帰では、画面から送られた版と保存済みの版が一致する下書きだけを更新する
- `conversations` の `cwd` と `worktree_id`。worktree の削除では、画面のサーバーが `cwd` が消した worktree のパスのときだけ書く。消した worktree を作り直したときはランナーが書き、`worktree_id` が空で `cwd` がプロジェクトのディレクトリのときだけ書く (`features/worktree-terminal.md`)
- `worktrees` の `removed_at`。どちらのプロセスも、`removed_at` が空のときだけ書く (`features/worktree-terminal.md`「書くプロセス」)
- `worktree_preparations`。ランナーが会話の作成と同じ取引で行を足し、画面のサーバーがその行の状態・段階・失敗の理由・注意の文を書く。作り直しで `failed` から `preparing` に戻すのも画面のサーバーである。定期タスクの配達で取得に失敗したときは、ランナーが会話と同じ取引で状態 `ready`・注意の文の行を足す (作り直しの対象にしない)。ランナーは行を足すだけで、同じ `worktree_id` の行があれば既存の会話を返す (`features/worktree-preparation.md`、`features/scheduled-tasks.md`「配達先」)
- `conversations` の `removed_worktree_id`。画面のサーバーは、worktree を消して会話を移すときに、`cwd` が消した worktree のパスのときだけ入れる。ランナーは、作り直した worktree へ会話を戻すときに空にする。スレッドを分岐する前に作り直せなかったときは、元の会話の値をスレッドに写す (`features/worktree-terminal.md`「消した worktree を作り直す」)
- `conversations` の `stage`、`stage_changed_at`、`stage_manual`。ランナーは AI の知らせと設計の完了と開発者の入力による戻しで書く。画面のサーバーは、開発者が `:status` でステータスを変えたときと、完了・取り下げの操作で書く。完了・取り下げの操作は `stage` と `stage_changed_at` を書き、`stage_manual` を真にする。取り下げのあとに遅れて届いた AI の知らせと設計の完了は受け付けない (`features/conversation-stage.md`「AI が知らせる工程」「開発者がステータスを変える」)
- `conversation_stage_events` の行の追加。ランナーは工程を求め直して変わったときに足し、画面のサーバーは完了・取り下げの操作で工程を変えたときと、開発者が `:status` でステータスを変えて求めた工程が変わったときに足す。どちらも行を足すだけで、既存の行を書き換えない
- `conversation_merge_approvals` の行。ランナーは AI の知らせで足し・上書きし、開発者の入力とマージの操作 (コンフリクト) で消す。マージの操作の進み具合と失敗の列と `merge_failed_issues` もランナーが書く。画面のサーバーは、`:status` でマージ承認から離れたときと、完了・取り下げのときに消す。`merged_at` がある行はどちらも消さない (`features/merge-approval.md`)
- `conversation_merge_queue` の行。ランナーが列に並べる操作、列の処理、衝突の記録、AI の知らせ (自動でマージし直す)、開発者の入力で書き・消す。画面のサーバーは、完了・取り下げのときと、`:status` で手動のステータスに変えたとき (マージ承認から離れたときと衝突を解いている最中のとき) に消す (`features/merge-approval.md`)
- `conversation_pr_merges` の行。ランナーが PR を出して CI がパスしたらマージする操作の開始と再開、PR の確認ごとの状態の更新、完了、開発者の入力による更新と削除で書き・消す。画面のサーバーは、完了・取り下げのときと、`:status` で手動のステータスに変えたときに消す (`features/merge-approval.md`)
- `image_blobs` と `conversation_images` の行。どちらのプロセスも行を足す。同じ `hash` の `image_blobs` の行は作り直さず、同じ `(conversation_id, image_id)` の `conversation_images` の行は上書きしない (通常の保存では挿入が失敗し、移行では読み飛ばす)。`image_blobs` の行を消すのは画面のサーバーだけである (この節の画像の置き場所)

会話の画像は SQLite に保存する。データのディレクトリに画像のファイルは置かない (`features/operations.md`「データの置き場所」)。保存先は `image_blobs` と `conversation_images` の 2 つの表である。貼り付けた画像と回答の画像は画面のサーバーが、ツールの結果の画像はランナーが、共有の保存処理 (`src/shared/images/store.ts`) を使って保存する。ランナーは、指示を送るときに貼り付けた画像を読み、回答を返すときに回答の画像を読む。画面のサーバーは、画面に表示するためにどの画像も読む (`features/conversation.md`「GET /api/conversations/:id/images/:imageId」)。

- `image_blobs` の行は、保存する中身の `hash` (SHA-256 の 16 進数)、`media_type`、`bytes`、`data` を持つ。中身が同じ画像は 1 つの行を共有する。同じ `hash` の行は作らない (`INSERT OR IGNORE`)
- `conversation_images` の行は、`conversation_id`、`image_id`、`blob_hash`、`created_at` を持ち、`(conversation_id, image_id)` が主キーである。同じ組の行は上書きしない (通常の保存では挿入が失敗する)。`conversation_id` は会話の行の削除で外部キーの ON DELETE CASCADE により消える。`blob_hash` に索引を張る
- 受け付ける形式は `image/png`・`image/jpeg`・`image/gif`・`image/webp` の 4 つである。PNG は画素を変えない可逆 WebP (`sharp` の `webp({ lossless: true, effort: 4 })`) に変換して保存し、`media_type` を `image/webp` にする。変換に失敗した PNG と、PNG 以外の形式は、受け取ったまま保存する。`media_type` は `image_blobs` の行ごとに持つ
- `<ID>` は画像の識別子 (ULID) で、`drafts.images`、`queued_instructions.images`、`stock_items.images`、`pending_answers.answers` の `images`、`answer` の記録の `images`、`tool_result` の記録の `images` に入る値である。`user_message` の記録の `images` は `{ path, media_type }` のまま残す
- `user_message` の `path` は `images/<画像を保存した会話の id>/<ID>.<拡張子>` の形で、ファイルの場所ではなく画像を指す識別子として使う。その名前のファイルはディスクに置かない。拡張子は保存した `media_type` から決める (`image/png` なら `png`、`image/jpeg` なら `jpg`、`image/gif` なら `gif`、`image/webp` なら `webp`)。`media_type` には保存した値を入れる
- `tool_result` の記録の `images` は `{ id, media_type }` で、`media_type` には保存した値 (PNG を WebP に変換したときは `image/webp`) を入れる。ほかの記録と入力は画像の識別子を持つ
- `conversation_id` と `<ID>` から画像を読むと、保存した `media_type` と `data` を返す。無ければ画像が見つからないとして扱う (`features/conversation.md`)。スレッドの会話から引くときは、自分の会話で見つからなければ親の会話でも探す。ストックの質問の画像は、件を持つ元の会話に属するためである (`features/stock-thread.md`「画像の持ち方」)

この表に無いテーブルと列の書き手は、そのテーブルを持つ機能設計書が決める。ストックとスレッドは `features/stock-thread.md`、質問の一覧は `features/recap.md` の「書く列の分担」の表にある。2 つのプロセスが書くテーブルは、SQLite の WAL と書き込みのロックで直列にする (「マイグレーション」の接続の設定)。

### 画面のサーバーからランナーへの操作

ソケットの上の HTTP で送る。入出力は JSON で、形は `src/shared/ipc.ts` の Zod のスキーマが正本である。API の名前空間 (`/api`) とは別の内部の口で、ブラウザからは呼べない。

| メソッド | パス | 用途 | 主な入力 | 主な出力 |
| --- | --- | --- | --- | --- |
| POST | `/conversations` | 会話を始める | `project_id`、`kind`、`cwd`、`worktree_id?`、`parent_conversation_id?`、`title`、`message?`、`worktree_preparing?` | `conversation_id` |
| POST | `/conversations/:id/messages` | 指示を送る | `text`、`images`、`interrupt`、`client_id`、`origin`、`restore_draft?`、`stock_ids?`、`expected_agent_revision?` | `result` (`delivered` / `queued`)、`queued_id?`、`seq?` |
| POST | `/conversations/:id/queue/deliver` | 残った届く前の指示をいま届ける (BR-088) | なし | `seq` |
| POST | `/conversations/:id/stop` | AI を止める | なし | `run_state` |
| POST | `/conversations/:id/questions/cancel` | 待っている質問をキャンセルし、AI を止める | なし | `run_state` |
| POST | `/conversations/:id/merge` | マージ承認の会話をプロジェクトのマージ待ちの列に並べる (`features/merge-approval.md`「API」) | なし | `result` (`queued`)、`position` |
| POST | `/conversations/:id/pr-merge` | PR を出して CI がパスしたらマージする操作を始めるか、人間の判断待ちのあいだ止まっている操作を続ける (`features/merge-approval.md`「API」) | なし | `result` (`started` / `resumed`) |
| POST | `/conversations/:id/resume` | 止まった作業を再開する | なし | `seq` |
| POST | `/conversations/:id/messages/:clientId/retract` | 送った発言を取り消す (`features/conversation.md`「送った発言の取り消し」) | なし | `draft` |
| POST | `/conversations/:id/messages/:clientId/retract-record` | 番号を指定して送った発言を取り消す | `seq` | `draft` |
| POST | `/conversations/:id/fork` | 分岐して新しい会話を作る (スレッド) | `title`、`kind` | `conversation_id` |
| POST | `/conversations/:id/answers` | 未回答の確認を伴わない回答を送る | `request_id`、`question_seq?`、`draft_revision?`、`answers` (質問の位置ごとの回答。回答は `choices`、`text`、`images?` を持つ) | `result` (`answered` / `delivered` / `queued`)、`seq?` |
| POST | `/conversations/:id/answers/checked` | 未回答の確認を受けた回答を照合して送る | `request_id`、`question_seq`、`draft_revision?`、`answers` | `/conversations/:id/answers` と同じ |
| POST | `/conversations/:id/permissions/:requestId` | 許可の確認に答える | `behavior` (`allow` / `deny`)、`message?` | `seq` |
| GET | `/conversations/:id/commands` | スキルとスラッシュコマンドの候補。一覧が無いときは待たずに返し、裏で取る (「Agent SDK を包む Port」の「候補の一覧」) | なし | `commands` (`name` は先頭の `/` を含まない名前、`description`)、`loading` |
| POST | `/conversations/:id/title` | 会話の題名を変える (`features/conversation.md`「開発者が題名を変える」) | `title` (画面のサーバーで検査済み) | `title` |
| POST | `/conversations/:id/agent` | 開発者が始めた会話の AI の設定を保存する (`features/agent.md`「会話の設定」) | `agent`、`api_provider`、`model_override`、`expected_revision` | `agent`、`api_provider`、`model_override`、`agent_revision` |
| POST | `/conversations/:id/release` | 実行を手放し、利用枠の戻りを待つタイマーを外す | なし | `run_state` |
| POST | `/conversations/:id/release/reserve` | 実行を手放し、会話を完了にする・取り下げる・削除する・スレッドを終える操作の保存まで予約する (`features/stock-thread.md`「終了の予約に使う内部の口」) | `only_idle?`、`idle_only?` (スレッドを確定事項つきで終了する場合) | `token` |
| POST | `/conversations/:id/release/complete` | 終了の予約を解除する (同上) | `token` | なし |
| POST | `/conversations/:id/stock/send` | ストックを送る (`features/stock-thread.md`) | `kinds`、`stockIds?`、`attempt_id?`、`expectedAgentRevision?` | stock-thread.md の `POST /api/conversations/:id/stock/send` の 200 と同じ |
| POST | `/conversations/:id/finish/propose` | スレッドの確定事項の案を求める (`features/stock-thread.md`「スレッドを終える」) | なし | `run_state` (`working`) |
| POST | `/flow/projects/:id/stop` | プロジェクトの解除の前に、そのプロジェクトの会話を止める (`features/project-settings.md`「解除」) | なし | `stopped_conversation_ids` |
| POST | `/stats/aggregate` | 統計の集計をその場で行い、終わってから返す (`features/stats.md`「統計の集計」) | なし | なし |
| POST | `/improvements/apply` | 採用した改善案の変更をまとめて最新の既定ブランチに当て直して反映する。反映の回を作って反映中にしたら応答を返し、反映は応答の後に続ける (`features/improvements.md`「反映の手順」) | `improvements` (`improvementId` と `diffHash` の配列)、`retryRunId?` | `runId`、`state` (`applying`) |
| POST | `/improvements/apply/:runId/messages` | 反映に失敗したときの AI との会話にメッセージを送り、返信を頼む。保存して返信を列に入れたら応答を返す (`features/improvements.md`「反映に失敗したときの AI との会話」) | `body` (1〜2,000 文字) | `message` (`id`・`author`・`body`・`changedDiff`・`failed`・`createdAt`) |
| POST | `/improvements/apply/:runId/close` | 反映の回を閉じる。回が `done` か `failed` のときだけ閉じ、閉じた時刻を返す (`features/improvements.md`「画面 (PC)」「POST `/api/improvements/apply/:runId/close`」) | なし | `closedAt` |
| POST | `/improvements/:id/adopt` | 改善案を採用するか、採用を取り消す (`features/improvements.md`「改善案の持ち方と状態」) | `adopted` (真偽) | `state` (`adopted` / `open`) |
| POST | `/improvements/:id/reject` | 理由の文を書いて改善案を却下する (`features/improvements.md`「改善案の持ち方と状態」) | `reason` (却下の理由の文。1〜500 文字) | `state` (`rejected`) |
| POST | `/improvement-items/:id/comments` | 変更の単位にコメントし、AI に返信を頼む。コメントと引用を保存して返信を列に入れたら応答を返す (`features/improvements.md`「コメントと AI の返信」) | `body` (1〜2,000 文字)、`quote?` (引用。`source` (`diff` / `file` / `background`)、`path`・`start`・`end` (`diff` と `file` のとき)、`lines`。200 行・合計 20,000 文字まで) | `comment` (`id`・`author`・`body`・`quote`・`changedDiff`・`failed`・`createdAt`) |
| POST | `/improvements/round` | 手動の回を始める。拾う会話の件数 (`pickLimit`) を指定できる。改善を止めているときは `pickLimit` を指定したときだけ始め、無ければ 409 を返す。始めたら応答を返し、回は応答の後に続ける (`features/lessons.md`「回」、`features/improvements.md`「POST `/api/improvements/round`」) | `pickLimit?` (1 以上の整数。手動の回で拾う会話の件数。改善を止めているときは必須。省略時は上限なし) | なし (202) |
| POST | `/improvements/round/retry` | やり直しの回を始める。拾う会話は拾わず、`improvement_retry_items` に残した候補と教訓だけを処理する。改善を止めていても始める。回が動いていれば 409、やり直す対象が無ければ 409 を返す。始めたら応答を返し、回は応答の後に続ける (`features/lessons.md`「回」、`features/improvements.md`「POST `/api/improvements/round/retry`」) | なし | なし (202) |
| POST | `/schedule/tasks` | 定期タスクを作る (`features/scheduled-tasks.md`「API」) | `title`、`prompt`、`timing`、`target`、`actor_conversation_id?`、`edit_conversation_id?` | 作ったタスク |
| POST | `/schedule/tasks/:id/edit` | 定期タスクを変える。一時停止と再開もここで行う | `expected_revision`、`title?`、`prompt?`、`timing?`、`target?`、`active?`、`actor_conversation_id?` | 変えたタスク |
| POST | `/schedule/tasks/:id/run` | 定期タスクの指示を今すぐ 1 回配達する | `expected_revision` | `conversation_id`、`conversation_title`、`delivered_at` |
| POST | `/schedule/tasks/:id/delete` | 定期タスクと配達の記録を消す | `expected_revision` | `deleted: true` |
| POST | `/schedule/tasks/clear-ended` | 終了した定期タスクと配達の記録を消す | なし | `deleted` (件数) |
| POST | `/schedule/retry` | 終了した会話が応答に戻ったときに、その会話を `new_once` の配達先とする配達できない有効なタスクをもう一度試す (`features/scheduled-tasks.md`「配達と管理の操作の順」) | `conversation_id` | なし |
| POST | `/schedule/detach` | 削除した会話を配達先にしていた `new_once` のタスクの紐付けを解除する (`features/scheduled-tasks.md`「会話の削除による紐付けの解除」) | `conversation_ids` (消した会話とスレッドの ID の配列) | なし |
| POST | `/schedule/tasks/:id/edit-conversation` | 定期タスクの編集の会話を用意する。無ければ会話を作って紐付け、残っている会話があればそれを返す (`features/scheduled-task-chat.md`「会話の作成と紐付け」) | なし | `conversation_id`、`created` |
| POST | `/test/clock/advance` | テスト用の時計を進める。`MANTRA_FAKE_CLOCK=1` のときだけ登録する (`features/operations.md`「環境変数」) | `ms` | `now` |
| GET | `/agents/:agent/models` | エージェントのモデル一覧と接続先の利用可否 | クエリ `apiProvider?` | `models`、`apiProviders` (`features/agent.md`「モデルの一覧」) |
| GET | `/health` | 生きているかと版 | なし | `pid`、`started_at`、`version` |
| GET | `/changes` | ランナーからの変化の知らせを受け続ける | なし | 改行区切りの JSON の流れ |

- 画面のサーバーは、`MANTRA_FAKE_CLOCK=1` のときだけ `POST /api/test/clock/advance` を開き、本文の `ms` をランナーの `/test/clock/advance` へ渡す。本番の起動では `MANTRA_FAKE_CLOCK` を指定できない
- 親会話からスレッドを始める操作と分岐は、親会話の直列処理で行う。待っている間に親が終了したら 409 を、削除されたら 404 を返す
- `only_idle` を指定して終了を予約する場合、ランナーは同じ会話で先に届いた操作を処理してから状態を読む。作業中、回答待ち、許可待ちなら、AI を止めずに 409 を返す
- 状態が合わない操作は 409 (`conflict`) を返す。例: 作業中でない会話の停止、再開できない状態の会話の再開、待っていない許可の確認への答え
- ランナーが操作の途中で予期しない失敗をしたときは、500 (`internal`) を返す。`message` は、どの操作でも「操作に失敗しました。もう一度操作してください。」とし、ログには `runner.ipc` の `error` の行で原因を残す。マージの口だけは「マージできませんでした。<理由>」、PR の自動マージの口だけは「PR を出してマージを始められませんでした。<理由>」とする (`features/merge-approval.md`)。会話の直列処理の中で失敗したときだけは、マージの口を除き、`message` を「会話の操作に失敗しました。もう一度操作してください。」とする。直列処理の中で動く操作の例は、指示を送る、再開である。会話を始める操作でも、直列処理に入る前の保存で失敗したときは「操作に失敗しました。もう一度操作してください。」になる
  - 理由: 予期しない失敗を受け止める処理は 1 つで、会話の操作のほかに、改善案の操作 (`/improvements`)、プロジェクトの停止も受け持つ。会話と名指す文にすると、たとえば改善案のコメントの返信が失敗したときに、画面に会話の操作の失敗と出る
  - 採らなかった案: 改善案などの操作ごとに専用の受け止めを置き、操作の名前を入れた文を返す。操作を足すたびに受け止めも足す必要があり、足し忘れた操作では会話の失敗の文に戻る
- 再開できるのは、`stopped` (`restarted`)・`failed`・`usage_limited` の会話だけである (`features/conversation.md`)
- ランナーにつながらない、応答期限 (原則 10 秒) を過ぎた、または知らせの流れが切れた場合、画面のサーバーは API に 503 (`runner_unavailable`) を返す。`message` は「AI を動かすプロセスにつながりません。少し待ってから、もう一度操作してください。」とする。マージの口の期限切れだけは「マージの応答がありませんでした。少し待ってから、一覧で結果を確かめてください。」、PR の自動マージの口の期限切れだけは「PR の操作の応答がありませんでした。少し待ってから、一覧で結果を確かめてください。」とする (`features/merge-approval.md`)
- `/stats/aggregate` の応答期限は 120 秒とする。期限を過ぎたら画面のサーバーは 503 を返し、ランナーは受け付けた集計を最後まで行う (`features/stats.md`「統計の集計」)
- マージの口 (`POST /conversations/:id/merge`) と PR の自動マージの口 (`POST /conversations/:id/pr-merge`) の応答期限は 60 秒とする (`features/merge-approval.md`「API」)
- 手動の再開、作業場所と会話の AI の設定変更、ストック送信の受付を確定する前に、IPC の切断と期限を確認する。画面のサーバーは、10 秒後の時刻を Unix ミリ秒で `x-mantra-ipc-deadline` に渡す
- ストック送信の応答が途切れたときは、保存済みの受付結果を取り出す (`features/stock-thread.md`「POST /api/conversations/:id/stock/send」)
- 質問と許可の確認の `request_id` は、ランナーが `question` / `permission_request` の記録の `payload` に入れる
- 画面のサーバーは、保存済みの回答と質問の `question_seq`、`request_id` を渡す。秘密の質問を含む場合は `pending_answers.revision` を `draft_revision` に入れる。未回答の確認を受けた送信は、質問番号が必須の `/answers/checked` に送る
- 質問番号のある送信では、ランナーは受付のトランザクションで保存済みの通常の回答を照合する。秘密の質問を含む場合は下書きの版も照合する。違いがあれば 409 `answers_changed` を返し、新しい下書きを残す
- 画面のサーバーだけを更新したとき、旧ランナーが `/answers/checked` を知らなければ、画面のサーバーは送信を止める。公開 API から 503 `runner_unavailable` を返し、ランナーの更新を案内する (`features/operations.md`「更新」)
- Codex へ切り替える前に、画面のサーバーはランナーから Claude Code のモデル一覧を取得する。ランナーがこの操作に対応していれば、Codex の実物を組み込んでいなくても切り替えられる。未対応なら 503 を返し、ランナーの更新を案内する
- 回答の操作の `result` は、質問を待っている会話に答えを返したとき `answered` とする。待ちの消えた質問の回答を指示の文にして送ったときは、指示を送る操作と同じく `delivered` か `queued` とする。`seq` は、記録を書いたときだけ返す
- `/flow/projects/:id/stop` は、作業中と回答待ち・許可待ちの会話を止める。作業中でない `usage_limited` と `stopped` (`restarted`) の会話も、`stopped` (`user`) にし、利用枠の戻りを待つタイマーを外す。`idle` で `background_tasks` が 1 以上の会話も、バックグラウンドのタスクを止めて `stopped` (`user`) にする。その会話でタスクの終わりに SDK が始めた番が動いていれば、作業中の会話と同じく番も止める。この操作では、作業中でない会話も 409 にしない
- `client_id` は、画面が送信ごとに作る ULID である (API の `clientMessageId`)。二重の送信の判定は、ランナーのこの操作の 1 か所だけで行う
- 同じ会話で、同じ `client_id` が 10 分以内に届いていたら、ランナーは何もせずに前の結果を返す。届いていたかは、届く前の指示の `client_id` と、記録の `user_message` の `client_receipts` で調べる
- 預けた指示は、`client_id` を `queued_instructions.client_id` に持つ。まとめて届けるときは、`user_message.client_receipts` に各指示の `client_id`、受付時刻、初回の結果を対応付けて残す。預けた指示の `client_receipts` には元の `queued_id` も入れる。`client_ids` と `queued_ids` は、まとめた指示の番号の一覧である。`queued_ids` には、`client_id` がない預かりや、配達できず預かりに戻した元の行の ID も残す
- ほかの機能が操作を足すときは、その機能設計書に書き、`src/shared/ipc.ts` に足す

指示を送る操作の動きは、会話の状態で決まる。

| 会話の状態 | `interrupt` | 動き |
| --- | --- | --- |
| `idle` / `stopped` / `failed` / `usage_limited` | どちらでも | 残っている届く前の指示を書いた順に並べ、最後に新しい指示を付けて、すぐに 1 通で届ける。止まっていた会話はこの指示で再開する。`origin` が `child_merged` か `command_stopped` か `schedule` か `implementation` の行はこの 1 通に混ぜず、別の `user_message` として届ける |
| `working` / `waiting_answer` / `waiting_permission` | `false` | `queued_instructions` に預ける |
| `working` / `waiting_answer` / `waiting_permission` | `true` | AI を止め、届く前の指示を書いた順に並べ、最後に新しい指示を付けて 1 通で届ける。`origin` が `child_merged` か `command_stopped` か `schedule` か `implementation` の行はこの 1 通に混ぜず、別の `user_message` として届ける |

1 通にまとめるときは、各指示の本文を空行 1 つで区切ってつなぐ。画像は、まとめた指示の画像を書いた順に並べる。ストックから送った指示も同じで、件の順に件の画像を並べる (`features/stock-thread.md`「画像の持ち方」)。

質問か許可の確認を保留しているあいだに割り込みか停止が来たら、保留を拒否で解いてから AI を止める。拒否の理由は「開発者が割り込んだ」とする (`features/conversation.md`)。

`origin` は発言の出どころで、記録の `user_message` に残す。値は「会話の記録の種類」の表にある。

### ランナーからの知らせ

`GET /changes` の応答は終わらない流れで、1 行に 1 件の JSON を書く。知らせを受けた画面のサーバーは、変更内容を SQLite から読む。

```ts
type RunnerNotice =
  | { kind: "conversation"; conversation_id: string; seq: number; type?: string; run_state: RunState; project_id: string }
  | { kind: "delta"; conversation_id: string; text: string }
  | { kind: "output_tokens"; conversation_id: string; tokens: number; decode: { tokens: number; ms: number; streaming: boolean } | null }
  | { kind: "conversation_parts"; conversation_id: string; parts: ("queue" | "answers" | "draft" | "stock" | "threads" | "status_line" | "background_tasks" | "background_wait" | "title" | "stage" | "pull_requests" | "merge" | "timeline" | "workspace")[] }
  | { kind: "usage_windows"; windows: UsageWindows } // features/status-line.md「値の持ち方」
  | { kind: "project"; project_id: string }
  | { kind: "conversations_deleted"; conversations: { conversation_id: string; project_id: string }[]; notifications: { conversation_id: string; ids: string[] }[] }
  | { kind: "merge_completed"; conversation_id: string } // features/worktree-terminal.md「マージが済んだときの片付け」
  | { kind: "improvement"; improvement_id: string } // features/improvements.md「改善案の持ち方と状態」
  | { kind: "improvement_apply" } // features/improvements.md「画面 (PC)」
  | { kind: "improvement_state" } // 本書「ランナーからの知らせ」
  | { kind: "schedule" } // features/scheduled-tasks.md「配信と更新」
  | { kind: "notice"; level: "info" | "error"; message: string; conversation_id?: string };
```

- `conversation` は、記録を保存するたびに出す。`seq` はその会話の `last_seq`、`type` は保存した記録の種類 (「会話の記録の種類」) である。記録を 1 件保存するごとに 1 件出す。`type` の無い知らせは、下の「配信 (`/ws`)」の表の「上のどれにも当たらない」として扱う
- `delta` は、AI の発言の書きかけの文字である。保存しない。会話ごとに 100 ミリ秒の間の分をまとめて 1 件にする
- `delta` を出すのは、サブエージェントでない AI の発言 (`parent_tool_use_id` が無いもの) だけにする。1 つの会話で同時に書きかけになる発言は 1 つである
- `output_tokens` は、作業中の表示に出す、AI が出力したトークンの数と、出力の速さの材料である。数え方は「番の途中の出力トークンの数」に従う。保存しない。会話ごとに 500 ミリ秒の間に変わった分を、最後の値の 1 件にまとめる。まとめた知らせを出すときに、生成中の材料の経過ミリ秒を求める
- `conversation_parts` は、記録以外のものが変わったときに出す (届く前の指示、送る前の回答、ストック、スレッド、ステータスラインの値、バックグラウンドのタスクの数、待っている内訳、会話の題名、開発者が始めた会話の工程、会話に結びついた PR の状態、マージ待ちの位置とマージの進み具合と失敗とマージ済み、PR の自動マージの状態、worktree の準備の状態)
- `conversation_parts` の `parts` の `workspace` は、画面のサーバーが配るためだけに使い、ランナーは送らない
- 操作の受け付けを始めたランナーは、`features/status-line.md`「値の持ち方」の利用枠のどれかを書き替えたときに `usage_windows` を知らせる
- `improvement` は、改善案か変更の単位を足したときと、改善案の状態・`reject_reason`・`error`・`diffHash`・題・本文・変更の単位の `replying_since`・`conflict_resolved` を書き替えたときに出す。コメントか失敗の会話のメッセージを足したときと、反映の回の状態・`applied_count`・`failures`・`finished_at` を書き替えたときにも出す (閉じる操作は `improvement_apply` を出す)。画面のサーバーは、配信の `improvements` に `changed` を送る
- `improvement_apply` は、反映の回を新しく閉じたときに出す。画面のサーバーは、配信の `improvements` に `changed` を送る
- `improvement_state` は、`settings` の `improvement_state` を書き替えたときに出す。回の進み具合 (`progress`) だけを書き替えたときと、回の外で教訓の抽出が成功して候補を保存したとき (候補が 0 件のときも含む) にも出す。回の外は、会話が完了したときと、完了したときに番が動いていて番の終わりを待った会話である。このとき `settings` の `improvement_state` は書き替えない。画面のサーバーは、配信の `app` の `settings_changed` を送る
- `schedule` は、定期タスクの作成・変更・一時停止・再開・今すぐ実行・削除・終了したタスクの削除・配達・会話の削除による紐付けの解除のあとに出す。画面のサーバーは、配信の `app` の `schedule_changed` を送る
- タイムラインの更新を保存したときも、`conversation_parts` (`timeline`) を出す (`features/work-monitor.md`「タイムラインの更新」)。この知らせのために会話のイベント番号を進めない
- `notice` は、開発者に知らせる AI 側の出来事である。例: 預けた指示の画像が見つからず外して届けた。画面のサーバーは、これを AI 側の知らせの通知にする (`features/notices.md`「AI 側の知らせ」)。同じ処理で会話を失敗 (`failed`) か `stopped` (`error`) に移すときは送らない。失敗は判断待ちの通知で知らせるためである
- `conversations_deleted` は、ランナーが消費済みの完了した会話を削除したときに出す。`conversations` は消した会話とそのプロジェクト、`notifications` は消す前に読んだ、その会話を対象とする通知の ID である。画面のサーバーは、`notifications` の ID をそのまま使って push を取り下げて `notification_dismissed` を配信し、配信の `inbox` に消した会話の ID とプロジェクトの ID の `changed` を送る。通知の行はもう消えているので、行を引き直さない (`features/operations.md`「データの削除」)
- `merge_completed` は、マージ承認のローカルマージか PR の自動マージが済んだとき (マージの記録を確定したとき) に出す。画面のサーバーは、その会話の片付けの依頼を処理する。起動したときと、ランナーとつなぎ直したときも、依頼の列が残っていれば処理する (`features/worktree-terminal.md`「マージが済んだときの片付け」)
- 知らせには番号を振らない。画面のサーバーは、つなぎ直したときに、購読中の対象を SQLite から読み直す (「配信」)。知らせが欠けても記録は欠けない

### 会話の記録の種類

`conversation_events` の 1 行が 1 件である。列の定義は DESIGN.md「データスキーマ」参照。`seq` は会話の中で 1 から 1 ずつ増え、`created_at` はランナーの時計で付ける。`payload` の形は `src/shared/events.ts` の Zod のスキーマが正本である。

| `type` | いつ書くか | 主な `payload` |
| --- | --- | --- |
| `user_message` | ランナーが AI に指示を送る直前 | `text`、`images`、`origin`、`client_ids?`、`queued_ids?`、`client_receipts?`、`question_ids?`、`handoff_text?` (保存済みの記録だけが持つ)、`imported?` (CLI 履歴から引き継いだ発言だけが持つ) |
| `assistant_text` | AI の発言が 1 つ終わったとき | `text`、`parent_tool_use_id`、`imported?` (CLI 履歴から引き継いだ発言だけが持つ) |
| `tool_use` | AI がツールを呼んだとき | `tool_use_id`、`name`、`input` (表示に要る項目だけ。`Bash` は 1 行目と説明、`run_in_background` が真のときは `command` の全文と `run_in_background`、`Edit` と `Write` は `file_path` だけ)、`parent_tool_use_id` |
| `tool_result` | ツールの結果が届いたとき | `tool_use_id`、`is_error`、`lines` (本文から数えた行の数。本文は `content_z` に圧縮して保存する)、`question_answer?` (成功した `ask_developer` の回答の結果のときだけ真)、`truncated`、`bytes`、`images?`、`omitted_images?`、`parent_tool_use_id?` |
| `diff` | ファイルの編集の結果が届いたとき (`tool_result` の直後) | `tool_use_id`、`path`、`change` (`edit` / `create` / `update`)、`hunks`、`content?`、`truncated`、`parent_tool_use_id?` |
| `subagent_started` | サブエージェントの 1 回が始まったとき (本書「サブエージェントの記録」) | `task_id`、`run_id`、`agent_tool_use_id`、`tool_use_id`、`background`、`description`、`subagent_type`、`prompt`、`prompt_truncated` |
| `subagent_ended` | サブエージェントの 1 回が終わったとき | `task_id`、`run_id`、`agent_tool_use_id`、`status` (`completed` / `failed` / `stopped`)、`summary`、`truncated`、`usage`、`tokens?` (Codex と保存済みの記録。本書「サブエージェントの記録」) |
| `question` | AI が質問を出したとき (選択式の質問のツール、`ask_developer`) | `request_id`、`questions`、`secret?` (秘密の質問があるときだけ、0 始まりの位置の配列)、`source?` (`ask_developer` から出た質問のときだけ `ask_developer`)。`questions` の 1 問は `{ question, header, options, multi_select, images? }` を持ち、`images` は質問全体の画像の場所の配列 (空のときは省く)。`options` の 1 件は `{ label, description, recommended?, images? }` を持ち、`images` はその選択肢の画像の場所の配列 (空のときは省く)。`recommended` は `ask_developer` の `recommended` を写す |
| `answer` | 開発者の回答を受け付けたとき | `request_id`、`answers`、`as_message`、`queued_id?`。`answers` の各回答は `choices`、`text`、`images?` (画像の識別子の配列、1 問 20 枚まで) を持つ。秘密の回答は `features/agent.md`「質問と許可の確認」に従う |
| `permission_request` | AI がツールの実行の許可を求めたとき | `request_id`、`tool_name`、`input`、`title?`、`reason?`、`blocked_path?` |
| `permission_decision` | 開発者が許可か拒否をしたとき | `request_id`、`behavior`、`message?` |
| `turn_end` | AI の番が終わったとき | `subtype`、`usage`、`usage_by_model?`、`duration_ms`、`permission_denials`、`terminal_reason?`、`input_seq?`、`agent` (その番の AI の情報) |
| `stopped` | 作業が止まったとき | `reason`、`detail?`、`resets_at?`、`flow_trigger?` (保存済みの記録だけが持つ)、`previous_run_state?`、`background_tasks?`、`tasks_stopped?`、`question_cancelled?` |
| `resumed` | 止まった作業を再開したとき | `by` (`developer` / `usage_limit`。保存済みの記録には `flow` もある) |
| `background_tasks` | 持っているバックグラウンドのタスク、その生きているか、起動したツールの ID が変わったとき (本書「タスクの集合の記録」) | `tasks` |
| `background_command_ended` | バックグラウンドのコマンドが終わったとき、または 1 件止めたとき (本書「バックグラウンドのコマンドの終わり」) | `task_id`、`status` (`completed` / `failed` / `stopped`) |
| `retracted` | 開発者が送った発言を取り消したとき (`features/conversation.md`「送った発言の取り消し」) | `seq` (取り消した `user_message` の `seq`)、`client_id` |
| `agent_changed` | エージェントを替えたとき | エージェントの `from` と `to`、変更後の `to_api_provider` と `to_model_override` |
| `api_provider_changed` | 同じエージェントで接続先を替えたとき | 接続先の `from` と `to`、モデルの個別指定の `from_model_override` と `to_model_override` |
| `model_changed` | モデルの個別指定だけを替えたとき | 個別指定の `from` と `to` |
| `session_restarted` | 保存済みの dsh の記録だけにある | `from_cwd` と `to_cwd` |
| `auto_closed` | 書かない。保存済みの記録だけにある (`features/conversation.md`「会話に並べる行」) | `issues` (issue の番号。小さい順) |

設定の変更 1 回につき、ランナーは `features/agent.md`「会話の設定」に従って記録を 1 件だけ書く。モデルの個別指定が無いときは null を書く。保存済みの記録では、接続先やモデルの項目がなくてもそのまま読む。

- `tool_result` の本文は、保存するときに zstd (水準 3) で圧縮して `content_z` に置き、`payload` には入れない。`lines` は改行コードを `\n` にそろえたあとの空の行や空白だけの行を除いた行の数で、保存するときに数えて `payload` に入れる。`ask_developer` の成功した回答の結果 (本文が「開発者の回答:」で始まるもの) には、保存するときに `payload` に `question_answer: true` を入れる。画面はこれで新形式の `ask_developer` の呼び出しを本文に出さない。`GET /api/conversations/:id/events` と `/ws` の `event` (再送を含む) は `payload` の形をそのまま返す。畳んだ結果の要約に出す行の数と同じ数え方である。結果の文字は `GET /api/conversations/:id/events/:seq/content` が `content_z` を展開して `{ content: string }` で返す。ほかの記録はそのまま返す
- `tool_use` の `input` は、保存するときに表示と機能が読む項目だけに縮める。`Bash` は `command` の 1 行目と `description` を残し、`run_in_background` が真のときだけ `command` の全文を残す。1 行目は改行 (`\r\n` と `\n`) で区切った最初の行とし、先頭が空行なら空文字を残す。`Edit` と `Write` は `file_path` だけを残す。ほかのツールは入力をそのまま残す

引き継ぎの区切りは `agent_changed` だけである。区切りの後、指示を届けた番が正常に終わると、ランナーはその指示の `seq` を `turn_end.input_seq` に入れる。最新の区切りより後にこの記録があれば、引き継ぎは済んでいる。

`turn_end.agent` には、その番を実行したエージェント、API プロバイダー、実際のモデル ID と effort を記録する。Claude Code では番ごとの Stop フック、Codex では実行を開いたときに受けた effort を使う。利用量の集計と教訓の根拠には、その番の記録を使う。設定変更後も過去の記録を読み替えない。

利用量は入力、出力、キャッシュの作成、キャッシュの読み取りの 4 区分で記録する。各値は 0 以上の整数で、使わなかったキャッシュの項目は 0 にする。モデルは実際の応答から確かめた ID を使う。不明なら null とし、設定値や親のモデルで補わない。

次の型は新たに書く記録の形である。保存済みの記録では、当時のエージェントと接続先を受け付け、`agent` が無いものも読める。過去の料金の項目は保存したまま、読み出し時のスキーマで落とす。会話の API と `/ws` で過去の記録を再送するときも、料金は含めない。

```ts
type UserMessage = {
  text: string;
  images: { path: string; media_type: string }[]; // path はデータのディレクトリからの相対
  origin: "implementation" | "delegation" | "schedule" | "developer" | "queued" | "interrupt" | "stock" | "resume" | "flow" | "answer_text" | "finish_proposal" | "question_rewrite" | "merge_conflict" | "child_merged" | "command_stopped" | "pr_merge";
  schedule?: { task_id: string; title: string; occurrence_at: number }; // origin が schedule のときだけ付ける。occurrence_at は Unix ミリ秒
  client_receipts?: ({ client_id: string; received_at: number } & ({ result: "queued"; queued_id: string } | { result: "delivered" }))[];
  client_ids?: string[]; // 1 通にまとめた指示の client_id (届く前の指示の分を含む)
  queued_ids?: string[]; // まとめて届けた届く前の指示の id
  question_ids?: string[]; // 書き直しを頼んだ質問の id (origin が question_rewrite のときだけ。保存済みの記録だけが持つ)
  retract?: { sdk_uuid: string; turn_id?: string; resume_at: string | null; first: boolean; before: { run_state: string; stop_reason: string | null; resets_at: number | null } }; // 取り消せる発言だけに付ける。resume_at は first が真のときだけ null (本書「送った発言の取り消し」)
  imported?: true; // CLI 履歴から引き継いだ発言だけに付ける
};
type ToolResult = {
  tool_use_id: string;
  is_error: boolean;
  content?: string; // 結果の文字。画像を含む結果では、文字のブロックだけを改行でつなぐ。保存するときは zstd で圧縮して content_z に置き、payload には入れない。旧い記録だけが持つ
  lines?: number; // 保存した本文から数えた、空の行や空白だけの行を除いた行の数。旧い記録には無い
  truncated: boolean;
  bytes: number;
  images?: { id: string; media_type: string }[]; // 保存したツールの結果の画像。結果の中の順
  omitted_images?: number; // 保存できなかった画像の数。0 なら省く
  parent_tool_use_id?: string; // サブエージェントのツールの結果のとき、そのサブエージェントを起動した tool_use_id。会話の AI のツールでは省く
};
type Diff = {
  tool_use_id: string;
  path: string;
  change: "edit" | "create" | "update";
  hunks: { old_start: number; old_lines: number; new_start: number; new_lines: number; lines: string[] }[]; // lines は "+" / "-" / " " で始まる
  content?: string; // change が create のときのファイルの全体
  truncated: boolean;
  parent_tool_use_id?: string; // tool_result と同じ
};
type SavedTokens = {
  input_tokens: number;
  output_tokens: number;
  cache_creation_input_tokens: number;
  cache_read_input_tokens: number;
};
type ModelTokens = SavedTokens & { model: string | null };
type TurnEnd = {
  subtype: string;
  usage: SavedTokens;
  usage_by_model?: ModelTokens[];
  agent: { agent: Agent; apiProvider: ApiProvider | null; model: string | null; effort: string | null };
  input_seq?: number;
  duration_ms: number;
  permission_denials: number;
  terminal_reason?: string;
};
type Question = {
  request_id: string;
  questions: {
    question: string;
    header: string;
    options: { label: string; description: string; recommended?: boolean; images?: string[] }[];
    multi_select: boolean;
    images?: string[];
  }[];
  source?: "ask_developer"; // `ask_developer` から出た質問のときだけ付ける。ネイティブの質問ツールには付かない
};
type Stopped = {
  reason: "user" | "restarted" | "api_error" | "error" | "credits_required" | "usage_limit"; // conversations.stop_reason と同じ値
  detail?: string; // 開発者に見せる文
  resets_at?: number; // Unix ミリ秒。usage_limit のときだけ
  previous_run_state?: RunState; // restarted のときだけ。再起動の前の run_state
  background_tasks?: number; // 止める前の conversations.background_tasks。タスクも止まる stopped だけに入れ、0 なら省く (「バックグラウンドのタスクの数」)
  tasks_stopped?: true; // タスクも止まる stopped に入れる。数が 0 でも入れる。画面がサブエージェントを止まった扱いにするために使う (features/subagent.md「回と状況」)
  question_cancelled?: true; // 質問のキャンセルで止めた stopped に入れる。画面は、質問の区画を打ち切られた表示にし、区切りの文を「質問をキャンセルしました」にする
};
type SubagentStarted = {
  task_id: string; // SDK の task_id。続きの依頼で再開しても変わらない
  run_id: string | null; // SDK の run_id。回ごとに変わる。無ければ null
  agent_tool_use_id: string | null; // サブエージェントを起動したツールの実行の tool_use_id。分からなければ null
  tool_use_id: string | null; // この回を始めた実行 (1 回目は起動の Agent、続きは SendMessage) の tool_use_id。task_started の tool_use_id
  background: boolean; // task_started の is_backgrounded。無ければ false
  description: string;
  subagent_type: string | null;
  prompt: string | null; // この回の依頼の文。16 KiB まで
  prompt_truncated: boolean;
};
type SubagentEnded = {
  task_id: string;
  run_id: string | null;
  agent_tool_use_id: string | null;
  status: "completed" | "failed" | "stopped";
  summary: string; // サブエージェントの報告の文。64 KiB まで
  truncated: boolean;
  usage: { tool_uses: number; duration_ms: number } | null;
  tokens?: ModelTokens & { agent: "codex"; api_provider: null };
};
```

`origin` の値の意味は次のとおりである。

| `origin` | 出どころ |
| --- | --- |
| `developer` | 開発者が入力欄で書いて送った。会話には開発者の発言として出す |
| `queued` | 届く前の指示を、番の終わりにまとめて届けた。`queued_instructions.origin` に `child_merged` か `command_stopped` か `schedule` か `implementation` があるときは、その値を origin にして記録する |
| `interrupt` | 割り込みで、届く前の指示と新しい指示をまとめて届けた |
| `stock` | ストックの指示を送った (`features/stock-thread.md`) |
| `resume` | アプリが再開の文を送った。必要なら初回の実装の依頼や、AI が作った会話の最初の指示も添える |
| `implementation` | 設計の承認後、同じ会話に預けて番の終わりに届ける実装の依頼。開発者の発言には数えない (`features/design-implementation.md`) |
| `delegation` | AI が新しい会話に送った最初の指示。開発者の発言には数えない (`features/conversation-creation.md`) |
| `schedule` | 定期タスクが届けた指示。`payload` に `schedule` (`task_id`、`title`、`occurrence_at`) を持つ。会話には「定期タスク」の札で出す (`features/scheduled-tasks.md`) |
| `flow` | 保存済みの記録を読むためだけに残す。ランナーはもう送らない。会話には「自動フローが指示を送りました」の区切りの行で出す (`features/conversation.md`「会話に並べる行」) |
| `answer_text` | 停止か再起動で待ちが消えた質問への回答を、指示として送った |
| `finish_proposal` | スレッドを終えるときに、確定事項の案を求める決まった文を送った (`features/stock-thread.md`) |
| `question_rewrite` | 質問の書き直しを、ランナーが決まった文で頼んだ。保存済みの記録を読むためだけに残し、ランナーはもう送らない |
| `merge_conflict` | マージがコンフリクトしたとき、ランナーが会話に送った。既定ブランチの変更を取り込んで解くよう頼む。開発者の発言には数えない (`features/merge-approval.md`「コンフリクトしたとき」) |
| `child_merged` | 作った会話の実装がマージされて完了したとき、ランナーが元の会話に送った。開発者の発言には数えない (`features/merge-approval.md`「元の会話への知らせ」) |
| `command_stopped` | コマンドを止めたとき、ランナーが会話に送った。開発者の発言には数えない。工程を変えず、題名の要約のきっかけにしない (`features/background-commands.md`「コマンドを止めたあとの AI への知らせ」) |
| `pr_merge` | PR を出して CI がパスしたらマージする操作で、ランナーが会話に送った。PR の作成と、CI の失敗やコンフリクトの修正を頼む。開発者の発言には数えない (`features/merge-approval.md`「PR を出して CI がパスしたらマージする」) |

### Agent SDK のメッセージからの写し方

SDK のメッセージは、まず Port の出力 (「Agent SDK を包む Port」の `AgentOutput`) に写し、次に記録に写す。2 段に分けるのは、偽物が SDK の形を作らずに済み、写し方を SDK の見本で単体テストできるためである。

| SDK のメッセージ | `AgentOutput` | 記録 |
| --- | --- | --- |
| `system` の `init` | `init` (`session_id`、`model`、`fast_mode_state`、`plugins`、`plugin_errors`。`plugins` の `version` が無ければ `null`) | 書かない。`init` のスキルとコマンドは名前だけで説明が無いので、候補の一覧には使わない。モデルと fast mode は `conversations.status_line` に写す (`features/status-line.md`「値の集め方」) |
| `stream_event` の `content_block_delta` の `text_delta` | `text_delta` | 書かない。サブエージェントでなければ知らせの `delta` にする。文字数を出力トークンの数の見積もりに足す |
| `stream_event` の `message_start` | `message_start` | 書かない。出力トークンの数を数える区切りに使う。主の AI では発言の ID とモデルも覚える |
| `stream_event` の `content_block_delta` の `thinking_delta`・`input_json_delta` | `output_chars` (`thinking` か `partial_json` の文字数) | 書かない。出力トークンの数の見積もりに足す |
| `stream_event` の `message_delta` | `message_usage` (`outputTokens`) | 書かない。出力トークンの見積もりを置き換える。主の AI では発言ごとの最終値をモデル別の内訳にも使う |
| `assistant` の `content` の `text` | `assistant_text` | `assistant_text` |
| デフォルトの主の AI の `assistant` | `context_usage` (モデルと `message.usage` の入力・キャッシュ作成・読み取りの合計。入力が不明なら合計は null) | 書かない。最後の発言のモデルと測定値を使う |
| Ollama Cloud と Fireworks の主の応答の確定値 | `result` で `turn_end` の直前に `context_usage` を最大 1 件 | 書かない。下の規則で確定した最後の応答だけを使う |
| `assistant` で `parent_tool_use_id` があるもの | `subagent_message` (`parentToolUseId`、`messageId`) | 発言の ID を控え、保存済みの履歴と照合する (本書「サブエージェントの記録」)。ここで届く `message.usage` は集計しない |
| `assistant` の `content` の `tool_use` | `tool_use` | `tool_use` |
| `user` の `content` の `tool_result` | `tool_result` | `tool_result` |
| `user` の `tool_use_result` の `structuredPatch` (Edit、Write の `update`) | `tool_result` の `diff` | `diff` (`hunks`) |
| `user` の `tool_use_result` の `type: "create"` (Write) | `tool_result` の `diff` | `diff` (`content`) |
| `result` | `turn_end` (`usage`、モデルの内訳、`duration_api_ms`、モデルごとの上限 (Ollama Cloud と Fireworks は「Agent SDK を包む Port」参照)、`fast_mode_state`) | `turn_end`。止まった理由があれば続けて `stopped`。ステータスラインの値は `conversations.status_line` に写す |
| `assistant` の `error` | `assistant_error` | 書かない。番の終わりの理由の判定に使う |
| 「デフォルト」の `rate_limit_event` | `rate_limit` | 書かない。会話ごとに最後の 1 件を覚え、受け取ったままの形をログに出す。`settings` の `usage.rate_limit` に保存する (形は `features/project-settings.md`「利用量」)。`rateLimitType` と `utilization` があれば `usage.windows` も替える (`features/status-line.md`「利用枠の取り方」) |
| Stop のフックの入力 (`agent_id` が無いもの) | `effort` (`effort.level`。無ければ null) | 書かない。番の終わりに `conversations.status_line` の effort に写す |
| `system` の `task_started`、`task_notification`、`background_tasks_changed` | `background_task` (`task_started` では `toolUseId` に `tool_use_id` を、`parentTaskId` に `parent_task_id` を入れる。ほかは null) | 書かない。止めるときと、活動をタスクに引き当てるときと、タスクの集合の記録に `tool_use_id` を入れるときに使う |
| `system` の `task_started` で、`task_type` が `local_agent` | 上の `background_task` に加えて `subagent_started` (`uuid`、`taskId`、`runId`、`toolUseId`、`background`、`description`、`subagentType`、`prompt`) | `subagent_started` (本書「サブエージェントの記録」) |
| `system` の `task_notification` | 上の `background_task` に加えて `subagent_ended` (`uuid`、`taskId`、`runId`、`status`、`summary`、`usage`) | サブエージェントの回が始まり、まだ終了の記録が無いときだけ `subagent_ended` を書く。`local_bash` のタスクなら、代わりに `background_command_ended` を書く (本書「バックグラウンドのコマンドの終わり」) |
| `system` の `background_tasks_changed` | `background_tasks` (集合の全体。タスクごとの `task_id`、`task_type`、`subagent_type`、`parent_task_id`、`description`、`ambient`) | `background_tasks` (本書「タスクの集合の記録」)。本書「バックグラウンドのタスクの数」に使う |
| `system` の `task_progress`・`task_updated`、`tool_progress` (`task_id` か `parent_tool_use_id` があるもの) | `task_activity` (`taskId`、`parentToolUseId`) | 書かない。本書「バックグラウンドのタスクの数」の活動に使う |
| `canUseTool` の `AskUserQuestion` | Port の `onQuestion` | `question` |
| `canUseTool` のほかのツール | Port の `onPermission` | `permission_request` |
| 上のどれでもない `type` | 出さない | 書かない |

API エラーの合成メッセージ (`is_api_error_message` が真の `assistant` の `text`) は、`assistant_text` に `apiError: true` を付ける。Ollama Cloud と Fireworks の実行では、これを記録せず、接続先の失敗の文にサニタイズした `assistant_error` として扱う。

- SDK のメッセージの流れには、開発者の指示は出てこない。ランナーは指示を送る直前に `user_message` を自分で書く
- `sdk_uuid` は SDK の `uuid` に、ブロックの種類と 0 始まりの番号を付けて作る (例: `<uuid>:text:0`)。1 件の SDK メッセージに複数のブロックが入るためである。同じ識別子の 2 件目は書かない。差分は、ツールの結果の識別子に `:diff` を付ける
- `parent_tool_use_id` がある発言・ツール・結果・差分は、サブエージェントのものである。同じ種類で保存し、`parent_tool_use_id` で親のツールの実行に結びつける。結果と差分では、`parent_tool_use_id` が無いとき (会話の AI のツール) は項目ごと省く
- `tool_result` の `content` は、文字に直して 64 KiB までを保存する。超えた分は切り、`truncated: true` と元の `bytes` を入れる。保存する本文は zstd (水準 3) で圧縮して `content_z` に置き、`lines` は切ったあとの本文から数える
- `tool_result` の `content` が配列で、`type` が `image` のブロックを含むときは、画像を記録の文字に入れない。文字のブロック (`type` が `text`) の `text` だけを改行でつないで `content` にする。画像のブロックを含まない配列は、配列を JSON の文字にしたまま `content` にする
- 画像のブロックのうち、`source.type` が `base64` で、`media_type` が `image/png` / `image/jpeg` / `image/gif` / `image/webp` のものを `AgentOutput` の `images` に入れる。ほかの画像のブロック (`source.type` が `url` など) は `omittedImages` に数える
- ランナーは、`tool_result` を記録する前に、`images` を 1 件ずつ画像として保存する (「書くプロセスの分担」)。保存できた画像の ID と保存した `media_type` を記録の `images` に入れる。`ask_developer` の結果の画像は保存しない (回答の記録が同じ画像の識別子を持つ)
- デコードした大きさが 5 MB を超える画像、21 枚目以降の画像、保存に失敗した画像は保存せず、`omitted_images` に足す。保存の失敗はログに残し、番は止めない
- 同じ `sdk_uuid` の `tool_result` をすでに記録していれば、画像を保存しない。記録されない画像を残さないためである
- `diff` の `hunks` は合わせて 5,000 行までを保存する。`create` の `content` も 5,000 行までとする。超えた分は切り、`truncated: true` を入れる
- `tool_use` の `input` は、文字の値ごとに 16 KiB までとし、超えた分は切る。ただし `report_review_findings` の入力は切らず、全文を保存する
- ステータス行には主の AI の最後の発言を使う。主の `message_start` で前の測定値を外し、発言 ID とモデルを覚える。開始通知がなければ主の発言 ID で区別する。子の開始、発言、使用量はこの組を変えない
- Ollama Cloud と Fireworks では、最後の応答で確定した入力だけを渡す
- 同じ応答の最後の `message_delta.usage` で `input_tokens` が数ならその値を使う。キャッシュ作成と読み取りもその応答の値を使い、通知にない区分だけを同じ発言の値から補う。キャッシュの記録自体がなければ 0 とする。入力 0 は欠損と区別する
- 出力数だけの通知やストリームのない応答では、同じ発言の `assistant` に終了理由と入力数がそろったときだけその値を使える。暫定の `assistant` で確定値を上書きしない。異なる ID や番の値を継ぎ足さない
- `result` で候補を読み取ってから、番ごとに忘れる。中断や失敗でも次の番に持ち越さない。ID やモデル、入力数が確かめられなければ使用率は不明とする。上限の選び方は `features/status-line.md`「コンテキストの計算」に従う。以下の利用量の集計とは分ける
- 主の AI の番の `usage` は、子を含まない `result.usage` の 4 区分をそのまま使う。`modelUsage` は子や補助処理を含む累計なので、利用量に加えない。ここから使うのはコンテキストの大きさだけである
- 主の AI の `message_start` の `message.id` と `message.model` を、対応する `message_delta` の最後の `usage` に結び付ける。`assistant` に同じ ID でモデル名があれば補える。番の中で同じ ID は 1 回だけ数え、番が終わるたびに忘れる
- どの発言にも同じモデルを使ったと分かれば、`agent.model` にその ID を入れる。複数または不明なら null にする。複数のモデルにまたがるときは、発言ごとの値をモデル別に足す。モデルを特定できない発言は null の行にまとめる。4 区分ごとの和がすべて `result.usage` と一致したときだけ `usage_by_model` を書く。内訳を確かめられないときは、番全体をモデル不明として扱う
- Codex は実行時に app-server から受け取ったモデルを使う。利用量の求め方は `features/agent.md`「Codex の出力の写し方」に従う
- 利用枠の判定はトークン数の記録と分ける。Ollama Cloud と Fireworks の知らせを Anthropic の利用枠の記録や再開の判定に使わない。集計は `features/project-settings.md`「利用量」に従う

決定: 画像のブロックを含まない配列の結果は、配列を JSON の文字にしたまま残す
理由: 文字の形を変えると、画像の表示と関係のない変更が広がる
採らなかった案: 文字だけの配列も、文字のブロックをつないだ文にそろえる (要約の行は読みやすくなるが、画像の表示と関係のない変更が広がる)

番の終わりの理由は、次の順に判定して `stopped` を書く。利用枠の判定は FEASIBILITY.md「PoC 結果 > usage-limit-detect」の推奨アプローチに従う。

| 条件 | `stopped.reason` | `run_state` |
| --- | --- | --- |
| 開発者の停止の操作のあとの `result` | `user` | `stopped` |
| 質問のキャンセルの操作のあとの `result` | `user` (`question_cancelled: true`) | `stopped` |
| 割り込みで番が終わり、続く指示を受理した | 書かない | 続けて書く `user_message` で `working` |
| 割り込みで番が終わり、続く指示を受理できず、会話に作業中の状態が残る | `error` | `failed` |
| 最後の `rate_limit` が `status: "rejected"` で、`overageStatus` が `allowed` / `allowed_warning` でなく、`errorCode` が `credits_required` | `credits_required` | `failed` |
| 最後の `rate_limit` が `status: "rejected"` で、`overageStatus` が `allowed` / `allowed_warning` でない | `usage_limit` (`resets_at` は `resetsAt` の 1000 倍) | `usage_limited` |
| `result` の `terminal_reason` が `api_error`、または `assistant_error` が `overloaded` / `server_error` などの API の失敗 | `api_error` | `failed` |
| `result` の `subtype` がほかの `error_*` | `error` | `failed` |
| `result` の `subtype` が `success` | 書かない | `idle` |
| ランナーの再起動で止めた (「ランナーの再起動」) | `restarted` | `stopped` |

`stopped.reason` と `run_state` の組は、`features/conversation.md`「状態と止まった理由」の表と同じである。

割り込みでは、前の番の終了か SDK の出力の終了を確かめてから、次の指示を扱う。出力を閉じた実行を、新しい指示には使わない。

次の指示を受理したときは、届く前の指示と新しい指示をまとめた `user_message` を書く。割り込んだ番の停止の合図は出さない。受理できなかったときは表に従い、会話に残った作業中の状態を確定して配信する。

`assistant` の `error` が `rate_limit` であることだけでは、利用枠切れと判定しない (DESIGN.md「既知の制約」)。

### サブエージェントの記録

ランナーは、サブエージェントの 1 回の始まりと終わりを `subagent_started` と `subagent_ended` に書く。画面がサブエージェントの状況と依頼の文と報告を出すためである (`features/subagent.md`)。発言とツールの実行は、ほかの記録と同じ種類で `parent_tool_use_id` 付きで書く (「Agent SDK のメッセージからの写し方」)。

- Claude Code の実行はサブエージェントを常に裏で動かすので (本書「サブエージェントを常に裏で動かす」)、新しく書く `subagent_started` の `background` は真になる。`background` が偽の記録は、この決まりを入れる前の会話にある

`agent_tool_use_id` は、そのサブエージェントを起動したツールの実行の `tool_use_id` で、次の順に決める。

1. `task_started` の `tool_use_id` が、この会話の `tool_use` のうち名前が `Agent` か `Task` のものを指すなら、その値。1 回目の始まりである。サブエージェントの中で起動したサブエージェント (`parent_tool_use_id` のある `tool_use`) も同じに扱う
2. 1 に当たらず、この会話に同じ `task_id` の `subagent_started` で `agent_tool_use_id` が空でないものがあれば、その値。`SendMessage` で頼んだ続きの回で、`tool_use_id` は `SendMessage` の実行を指す
3. どちらでもなければ `null` とし、ログに残す

- 1 と 2 は、この会話の記録から引く。ランナーの再起動のあとも同じに決まるよう、手元の対応表に頼らない
- `subagent_ended` の `agent_tool_use_id` は、対応する `subagent_started` から写す。対応は `features/subagent.md`「回と状況」に従う。同じ `task_id` でも、続きの回の開始後に前の回の終了が届くことがある
- `run_id` は SDK の `run_id` を写し、無ければ `null` にする。画面が回の始まりと終わりを対にするために使う (`features/subagent.md`「回と状況」)
- `subagent_type` は `task_started` の `subagent_type` を写し、無ければ `null` にする
- `prompt` は `task_started` の `prompt` を写し、無ければ `null` にする。16 KiB を超えた分は切り、`prompt_truncated` を真にする
- `summary` は `task_notification` の `summary` を写す。64 KiB を超えた分は切り、`truncated` を真にする。`usage` は無ければ `null` にする
- `subagent_ended.usage` には画面で使う所要時間とツールの回数だけを写す。`task_notification.usage.total_tokens` は、複数の発言に使ったトークンの合計を表さないため、集計には使わない
- `sdk_uuid` は、SDK の `uuid` に `:subagent_started` か `:subagent_ended` を付けて作る
- `task_type` が `local_agent` でないタスク (`local_bash`・`local_workflow` など) は、この 2 つの記録を書かない
- 記録から会話の AI の発言を読む処理は、`parent_tool_use_id` が空の `assistant_text` だけを読む。サブエージェントの発言を会話の AI の発言と取り違えないためである
- サブエージェントの発言 (最後の報告の文を含む) は、`forwardSubagentText: true` を渡した実行でだけ `assistant` のメッセージとして流れる。書きかけの文 (`stream_event`) は、この設定でも流れない (DESIGN.md「既知の制約」)

決定: 続きの回のサブエージェントを、記録の `subagent_started` から引いて最初の起動に結びつける
理由: 続きの回の `task_started` の `tool_use_id` は `SendMessage` の実行を指し、起動の行を指さない。`task_id` は続きの回でも変わらないので、同じ `task_id` の最初の回の記録から起動の行が分かる
採らなかった案: ランナーが会話ごとに対応表をメモリに持つ (ランナーの再起動で消え、再起動の後の続きの回を結びつけられない)

#### Claude Code の子のトークン数を確定する

ランナーは、子の終了を会話に記録したあとに SDK の履歴を読み、利用量だけを `subagent_usage` に保存する。終了の通知が来ても、子の最後の発言が履歴にまだ無いことがある。会話の表示を待たせず、同じ終了を 2 回書かないために記録を分ける。

1. `subagent_started` の `seq` ごとに、実行時の親のセッション ID、作業ディレクトリ、API プロバイダーを覚える。`task_id` と `run_id` は開始の記録から引く。同じ子への続きの依頼も、開始の番号を分ける。
2. 子の `assistant` から `message.id` を集める。`parent_tool_use_id` を、その回の `tool_use_id` または `agent_tool_use_id` に照合する。対象はその時点で動いている回だけである。1 つの発言が複数のブロックに分かれても、ID は集合に 1 回だけ入れる。発言の ID が無いか、どの回か決められないときは、その回の合計を確定しない。
3. 終了を記録するトランザクションで、会話 ID と開始番号をキーに `subagent_usage` の行を 1 件作る。`api_provider` には開始時の接続先を入れる。`end_seq` は `subagent_ended` の番号とする。終了の通知が無い前景の回は、起動ツールが完了を返した `tool_result` の番号を使う。裏での起動を受け付けただけの結果では終了にしない。終了の通知が後から来ても同じ回の行は作り直さない。
4. `usage_by_model` は初めは null とする。読み直せる回にだけ `session_id`、`cwd`、`message_ids` を残す。ID が 1 つもない回や、開始と終了を照合できない回は数えない。保存前にランナーが止まり、終了を見届けられなかった回も同じである。
5. 保存後、会話の操作や SDK の出力を待たせずに `getSubagentMessages(session_id, task_id, { dir: cwd })` を呼ぶ。子の ID は `task_id` である。結果が空か必要な発言が足りないときは、同じ 2 つの ID のまま `dir` を省いて再照合する。作業場所が変わっても履歴は元の場所に残るためである。返った `assistant` から、`message_ids` にある発言だけを選ぶ。前の回や、読み直す間に始まった次の回の発言は含めない。本文、ツールの入力、結果は取り込まない。
6. 発言の ID ごとに履歴上の最後の値を使う。`stop_reason` が入り、4 区分を読み取れた発言だけが確定した発言である。入力と出力は必須で、キャッシュの 2 項目は未使用なら 0 とする。対象の ID がすべてそろったら、各発言の `message.model` ごとに 4 区分を合計する。モデルが空か不明なら null の行にまとめる。
7. `usage_by_model` に `ModelTokens[]` (「会話の記録の種類」) を JSON で書く。同じ更新で `session_id`、`cwd`、`message_ids` を null に戻す。更新するのは開始番号・終了番号が一致し、内訳がまだ null で、再読用の情報が残る行だけである。先に確定した行、打ち切った行や会話の削除で消えた行には書き込まない。

履歴が空のとき、必要な発言がまだそろわないとき、読み出しに失敗したときは、同じ行を使って再度読む。会話が終了してもモデルは呼び出さず、保存した履歴だけを読む。

| 時点 | ランナーの操作 |
| --- | --- |
| 子の終了直後 | 最初の読み出しを行う |
| 親の番が終わったとき | 未確定の回を読み直す。親より後に子が終了した場合も、次の行の期限を使う |
| 子の終了から 1 秒、3 秒、10 秒、30 秒後 | 未確定の回を読み直す。同じ回の読み出しは並行させない。30 秒後の読み出しでも確定できなければ、再読用の 3 項目を null に戻す |
| ランナーが再起動したとき | 再読用の情報が残る行をすぐに読み直す。終了の記録の時刻から残りの期限を求める。すでに 30 秒を過ぎていれば、この 1 回を最後にする |

各回の利用量を集計する時刻は、`end_seq` が指す記録の `created_at` である。遅れて確定しても終了時刻を変えない。取得できなければ `usage_by_model` は null のまま残す。速報値や一部の発言の合計をその回の利用量にしない。読み出しの失敗は原因の種類だけをログに残し、会話の表示や実行を止めない。

#### Codex の子と保存済みの利用量

Codex は、子のスレッドから最後に受けた `total` を `subagent_ended.tokens` に写す (`features/agent.md`「Codex の出力の写し方」)。API プロバイダーは null、モデルはそのスレッドで確認できた ID とし、分からなければ null にする。累計を知らせのたびに加算しない。利用量の通知が無ければ `tokens` を省く。

利用量の API は `subagent_usage` に対応する行がある回では、その行の確定した内訳だけを使う。対応する行が無いときに限り、保存済みの `subagent_ended.tokens` を使う。過去の記録から新たな内訳を作らない。期間と表示の規則は `features/project-settings.md`「利用量」に従う。

### 会話の状態の移り変わり

`run_state` は、記録を保存するのと同じトランザクションで更新する (DESIGN.md「トランザクション境界」)。

| きっかけの記録 | 移った先 |
| --- | --- |
| `user_message` | `working` |
| `question` | `waiting_answer` |
| `permission_request` | `waiting_permission` |
| `answer`、`permission_decision`、`resumed` | `working` |
| `turn_end` (`success`) | `idle` |
| `stopped` | 上の表の `run_state` |
| `retracted` | 取り消した `user_message` の `retract.before` の `run_state` |
| `agent_changed`、`api_provider_changed`、`model_changed` | `idle`。受け付ける条件は `features/agent.md`「会話の設定」に従う |

- `stopped` を書くときに `stop_reason` と `resets_at` を入れる。次の `user_message`、`resumed` または会話の AI の設定変更で両方を空にする。`retracted` では `retract.before` の値に戻す
- `last_activity_at` は、タスクの集合の記録 (`background_tasks`) とコマンドの終わりの記録 (`background_command_ended`) を除くすべての記録の保存で、その記録の `created_at` にする

### 番の途中の出力トークンの数

ランナーは、サブエージェントでない AI (`parentToolUseId` が `null`) が出力したトークンの数を会話ごとに数え、変わるたびに知らせの `output_tokens` を出す。あわせて、メッセージごとにデコードの時刻を測り、出力の速さの材料を出す。数え方は、受けた出力と時刻から数と材料を求める純粋な関数にし、会話のモジュールの合図 (`outputTokens`) を `src/runner/app.ts` が知らせに渡す。作業中の表示が、AI が書き進めていることを数と速さで見せるためである (`features/work-monitor.md`「作業中の会話の表示」)。

| 受けた出力 | 数え方 |
| --- | --- |
| `message_start` | 前のメッセージの数を「終わったメッセージの合計」に足し、今のメッセージの文字数、確定した数、デコードの時刻と文字数と確定した数を空にする |
| `text_delta`・`output_chars` | 今のメッセージの文字数に足す。文字数はコードポイントの数 (`Array.from` の長さ) で数える。文字が 1 つ以上あり、デコードの最初のトークンの時刻が空なら、受けた時刻にする。デコードの文字数にも足す |
| `message_usage` | 今のメッセージの確定した数を、その値にする。デコードの確定した数にも同じ値を入れる。デコードの最初のトークンの時刻があって、デコードの終わりの時刻が空なら、受けた時刻を終わりの時刻にする |
| 主の `assistant_text`・`tool_use` | デコードの最初のトークンの時刻があって、デコードの終わりの時刻が空なら、受けた時刻を終わりの時刻にする |

- 知らせる数は「終わったメッセージの合計 + 今のメッセージの数」である。今のメッセージの数は、確定した数があればその値、無ければ文字数 ÷ 4 の切り上げとする
- デコードの終わりの時刻は、`message_usage` か主の `assistant_text`・`tool_use` の最初のものである。`message_usage` は Claude Code がストリームで受け取る API の確定値を持ち、Codex は送らない。Codex のように `message_usage` が届かないエージェントでは、`assistant_text` か `tool_use` でメッセージを閉じ、見積もりを使う
- 知らせの `decode` は、今のメッセージのデコードの材料 `{ tokens, ms, streaming }` である。最初のトークンを受ける前は null にする
  - `tokens` は、デコードの確定した数があればその値、無ければデコードの文字数 ÷ 4 の切り上げ
  - `ms` は、最初のトークンの時刻から、デコードの終わりの時刻 (確定したとき) か、まとめた知らせを出すときの時刻 (生成中) までのミリ秒。負なら 0
  - `streaming` は、デコードの終わりの時刻がまだ無ければ真
- 知らせるのは、数か `decode` が変わったときである。数が同じでも、最初のトークンを受けたとき、メッセージが確定したとき、`message_start` で空になったときは知らせる
- 数を 0 に戻すのは、`user_message`・`resumed`・`answer`・`permission_decision` を保存したときである。作業中の表示の番の経過と同じ起点から数えるためである。終わったメッセージの合計、今のメッセージの文字数、確定した数、デコードの状態を空にする
- 戻す前の数が 0 でなければ、`output_tokens` の 0 を知らせる。0 のままなら知らせない。数か `decode` が変わったときだけ知らせるためである
- 数はメモリーにだけ持つ。ランナーが再起動すると、作業中の会話は止まるので、引き継がない
- 知らせは 500 ミリ秒の間に変わった分を最後の 1 件にまとめる。生成中の `decode.ms` は、まとめた知らせを出すときの時刻で求める

決定: メッセージの途中は、届いた文字数から見積もり、メッセージの終わりに API の数で置き換える
理由: 出力トークンの数が届くのは、`message_delta` の `usage.output_tokens` (そのメッセージの中の累計) だけである。`message_delta` は、メッセージの本文のブロックをすべて流したあとに届く (Messages API のストリーミングの順。型は Agent SDK 0.3.332 が使う `@anthropic-ai/sdk` 1.14.0 の `BetaMessageDeltaUsage`)。これだけを使うと、AI が長く考えているあいだ数が増えず、作業が続いていることを示せない
採らなかった案: `message_delta` の数だけを出す (考えているあいだ数が止まる)。文字数から見積もった数だけを出す (日本語のように 1 文字が 1 トークンに近い文では、少なく見積もったまま残る)

### ランナーの中の合図

ランナーの中のほかのモジュールは、ソケットを通さずに、会話のモジュールが出す合図を受ける。

| 合図 | 出すとき | 主な受け手 |
| --- | --- | --- |
| `turnEnded` (`conversation_id`、番の最初と最後の `seq`、`subtype`) | `turn_end` を保存したあと | `features/lessons.md`「拾う列」、`features/conversation-stage.md`「PR の確認」 (番の終わりの契機)、`features/merge-approval.md`「列を処理する」 (作業中で待っていた会話の列の処理)、`features/merge-approval.md`「PR を出して CI がパスしたらマージする」 (PR の作成と修正のあとの確認) |
| `backgroundTasksEnded` (`conversation_id`) | バックグラウンドのタスクが外れて `conversations.background_tasks` が 0 になったあと | `features/merge-approval.md`「列を処理する」 (作業中で待っていた会話の列の処理)、`features/merge-approval.md`「PR を出して CI がパスしたらマージする」 (止まった・失敗の確認) |
| `runStateChanged` (`conversation_id`、前と後の `run_state`) | `run_state` が変わったあと | スレッドの元の会話への `conversation_parts` (`stock`、`threads`) の知らせ (`features/stock-thread.md`) |
| `stopped` (`conversation_id`、`reason`、`previous_run_state?`) | `stopped` を保存したあと | `features/lessons.md`「拾う列」、`features/merge-approval.md`「PR を出して CI がパスしたらマージする」 (AI が止まった合図の確認)、ランナーのログ |
| `inputRecorded` (`conversation_id`、記録の `seq` と `type`) | `origin` が `developer`・`stock`・`queued`・`interrupt`・`answer_text` の `user_message` か、`answer` か、`resumed` を保存したあと。`origin` が `schedule` の `user_message` では出さない | `features/conversation.md`「会話の題名」 (最初の指示の要約) |
| `conversationCompleted` (`conversation_id`) | 終了の予約を解除したとき (`/conversations/:id/release/complete`。会話を完了にしたときとスレッドを終えたとき) に会話の工程が完了 (`done`・`design_completed`) のときと、AI の `done`・設計の完了・マージの操作・PR の確認で工程が完了になったとき | `features/lessons.md`「拾う列」 |

合図の受け手が失敗しても、記録の保存は取り消さない。失敗はログに出す。

`origin` が `schedule` の `user_message` を保存したときは、`inputRecorded` を出さず、工程を戻す。戻す先は、完了か設計完了か取り下げかペンディングなら応答、マージ承認なら実装である。手順は `features/conversation-stage.md`「完了か設計完了か取り下げかペンディングかマージ承認の会話への開発者の入力」に従う。

### 番の始まりの番号

ランナーは、動いている番ごとに、その番の始まりの番号を持つ。どちらの番が動いているかは、番号を持つ番の種類で決まり、質問と許可の確認を受け付けるかの判定に使う (本書「質問と許可の確認を受け付ける番」)。番が動いていないときは番号を持たない。

| 番 | 始まりの番号 |
| --- | --- |
| ランナーが指示を送った番 | その指示の `user_message` の `seq` |
| タスクの終わりで SDK が始めた番 (本書「バックグラウンドのタスクの数」の「番が動いている」) | 番の始まりを知った時点の、会話の最後の記録の `seq` |
| SDK が始めた番の途中で、ランナーが指示を届けた番 | 届けた指示の `user_message` の `seq` |

- SDK が始めた番の途中で届けた指示は、その番に入る (本書「エッジケースの決定」の 8、DESIGN.md「既知の制約」の作業中に送った指示)。そのため、届けた時点でその番を、ランナーが指示を送った番と同じに扱う
- 番の `turn_end` のあとに、親の無い `message_start`・`assistant_text`・`tool_use` が届けば、新しい番として番号を決め直す
- ランナーは、指示を届けるたびに UUID を作り、`AgentSession.send` の `uuid` に渡す。取り消せる発言では、`retract.sdk_uuid` の UUID を渡す (本書「送った発言の取り消し」)
- 保存済みの `session_id` で開いた Claude Code の実行に最初の指示を届けたときは、その指示の始まりの知らせ (`prompt_started`) より前に、トークンがすべて 0 の `turn_end` (`success`) が届くことがある。`message_start`・`assistant_text`・`tool_use` (サブエージェントのものを含む) がまだ届いていなければ、この `turn_end` を指示の番の終わりとして扱わず、記録しない。SDK が指示より先に処理した、別のコマンドの終わりだからである。例: ランナーの再起動のあとに会話を開き直すと、SDK は止まったサブエージェントの知らせを指示より先に処理し、空の `result` を流す。範囲は、保存済みの `session_id` で開いた Claude Code の実行かどうかだけで決まる。例: ランナーの再起動のあとの再開、終了した会話への続きの送信、スレッドの最初の実行、取り込んだ会話の最初の実行

決定: 保存済みの `session_id` で開いた実行の最初の指示で、始まりの知らせより前に届いた、トークンが 0 の番の終わりは、指示を送った番の終わりにしない
理由: SDK は、開き直したセッションで uuid の無いコマンド (止まったタスクの知らせ) を指示より先に処理し、空の `result` を流す。これを番の終わりにすると、AI が指示を処理しているあいだ会話が指示待ちに見え、預けた指示が番の終わりを待たずに届く。前のプロセスが SIGTERM で終わったときは、この `result` の `modelUsage` に前のセッションの累計が入るので、`localOnly` では見分けられない
採らなかった案: 空の `result` をすべて読み飛ばす (ローカルのコマンドだけの番が終わらなくなる。ローカルのコマンドでは、始まりの知らせが `result` より前に届く)。すべての指示で読み飛ばす (始まりの知らせを流さずに番を終える実行で、番が終わらなくなるおそれがある。空の `result` が出るのは、開き直したセッションの最初のコマンドの前だけである。FEASIBILITY.md「PoC 結果 > agent-sdk-resume-notice」)

決定: SDK が始めた番の始まりの番号は、番の始まりを知った時点の会話の最後の記録の `seq` にする
理由: 指示の受理より前に始まった番は、受理したときの最後の記録の番号以下になる。受理より後に始まった番は、指示の `user_message` より大きくなる。どちらも記録を足さずに決まる
採らなかった案: その番の最初の記録の `seq` にする (`message_start` は記録を書かない。番の始まりを知ってから最初の記録を書くまでに指示を受理すると、受理より前に始まった番が受理より後の番に見える)
採らなかった案: ランナーが指示を送った番と同じ「番が動いている」印を立てる (`turnEnded` の番の最初の `seq` が変わる。応答の始まりで前の番の質問を回答済みにする処理も、SDK が始めた番で動くようになる)

### 質問と許可の確認を受け付ける番

ランナーは、ランナーが指示を送った番と、タスクの終わりで SDK が始めた番の両方で、AI の選択式の質問と許可の確認を受け付ける。どちらの番かは、本書「番の始まりの番号」の表で決まる。

| コールバックを受けたときの番 | 扱い |
| --- | --- |
| ランナーが指示を送った番が動いている | 最後に指示を届けてから、停止と割り込みを受けていなければ受け付ける |
| SDK が始めた番が動いている | 表の下の条件を満たせば受け付ける |
| どちらの番も動いていない (会話の AI のコールバック) | 番が動き出すまで待ち、動き出したら 1 行目か 2 行目で決める |
| どちらの番も動いていない (サブエージェントのコールバック) | 断る |

SDK が始めた番で受け付けるのは、最後に指示を届けてから、停止と割り込みを受けていないときである。

- コールバックを受けた実行がいまの実行でないときは、どの行でも断る
- 断るときは、質問も許可の確認も記録しない。質問には「この番は終了しました。」のエラーを返し、許可の確認には同じ文で拒否を返す
- サブエージェントのコールバックかは、SDK の `canUseTool` の `agentID` があるかで決める。Port は、質問と許可の確認の要求にこの区別を載せる (本書「Agent SDK を包む Port」)
- 3 行目の待ちは、次のどちらかで番が動き出したときに解き、受け付けの条件を見直す。1 つは SDK が始めた番の始まり (本書「数の変わり方」の「番が動いている」の 2 つ目) を読んだとき、もう 1 つはランナーが指示を届けて番を始めたときである。後者では、待っていた要求をランナーが指示を送った番のものとして 1 行目で決める。SDK は届けた指示を動いている番に入れるためである (本書「番の始まりの番号」)
- 出力の流れが終わったときと、実行が替わったときは、待ちを解いて断る
- 受け付けたあとの `run_state` は、本書「会話の状態の移り変わり」の表で移る。例: 質問で `waiting_answer`、回答で `working`、番の `success` の終わりで `idle` になる
- 回答と許可・拒否は、保留しているコールバックに返す。AI は同じ番の続きで答えを受け取る
- 質問・許可の確認とその答えは、番の始まりの番号を変えない
- アプリのツール `ask_developer` の呼び出しは、番が動いているあいだに届くので、ランナーが指示を送った番か SDK が始めた番として受け付ける。サブエージェントから呼ばれたときも同じに受け付ける。入力がスキーマに合わない呼び出しと、回答を待っている質問があるあいだの呼び出しは断る (`features/recap.md`「質問の受け取り」)
- `ask_developer` の質問の `request_id` は、ランナーが呼び出しごとに発行する。回答はネイティブの質問ツールの質問と同じく保留している待ちに返し、待ちを解くと、ツールの戻りとして答えの文を返す

SDK が始めた番で受け付けたあとの操作と出来事は、ランナーが指示を送った番と同じに扱う。違うのは、割り込みに失敗したときだけである (下の決定)。

| 回答待ち・許可待ちのあいだの操作と出来事 | 起きること |
| --- | --- |
| 開発者が止める | 保留を「開発者が割り込んだ」で解き、AI とバックグラウンドのタスクを止め、`stopped` (`user`) を書く |
| 開発者が質問をキャンセルする | 保留を「開発者が質問をキャンセルしました」で解き、送る前の回答を消して質問を回答済みにする。AI とバックグラウンドのタスクを止め、`stopped` (`user`、`question_cancelled: true`) を書く |
| 開発者が普通に指示を送る | 届く前の指示として預け、その番が `success` で終わったときに届ける (本書「届く前の指示と番の終わり」) |
| 開発者が割り込みで送る | 保留を解いて AI を止め、預けた指示と新しい指示を 1 通で届ける |
| 開発者が割り込みで送り、AI を止められない | 指示は届かない。止まった記録は書かず、割り込みを受けた印を割り込む前の値に戻す。番はそのまま続き、終わると「番の終わりの理由」の表のとおりに移る。預けた指示は、番が `success` で終わったときに届く |
| ランナーが再起動する | `stopped` (`restarted`) にし、前の状態を `previous_run_state` に残す (本書「ランナーの再起動」) |

決定: タスクの終わりで SDK が始めた番でも、質問と許可の確認を受け付ける
理由: AI は、サブエージェントを裏で待って番を終え、その結果を受けて開発者に聞くことが多い。この流れの質問は SDK が始めた番から出るので、断ると選択の画面が出ない。許可の確認が要るツールも、確認を出さずに拒否される
採らなかった案: ランナーが指示を送った番だけで受け付ける (上の流れで質問が必ず断られ、AI が文で質問し直す)

決定: どちらの番も動いていないときに届いた会話の AI のコールバックは、SDK が始めた番の始まりを読むまで待たせる
理由: SDK は、質問と許可の確認のコールバックを、出力の流れとは別に呼ぶ。そのため、ランナーが番の始まりの出力を読む前に、コールバックが届くことがある。番の始まりの `message_start` は、AI が応答を書き始めたときに流れる (`includePartialMessages: true`) ので、ツールの呼び出しのコールバックより先に SDK から届いている。待てば、タスクの終わり、番の始まり、質問の記録の順が保たれる
採らなかった案: コールバックを番の始まりとして扱う (タスクの終わりを読む前に番を始めると、終わったタスクが次の番まで数に残り、その番の終わりから 60 秒は数が 0 にならない)
採らなかった案: 番の始まりを知らないまま受け付ける (止める操作が番の終わりを待たずに返る)

決定: どちらの番も動いていないときに届いたサブエージェントのコールバックは断る
理由: 会話の AI の番の外で、裏のサブエージェントが出したものである。待たせると、番はそのサブエージェントが終わるまで始まらず、互いに待ち合う。受け付けると、答えたあとに番の終わりが来ないので、会話が作業中のまま残る
採らなかった案: 会話の AI のコールバックと同じに待たせるか受け付ける (上の理由)

決定: SDK が始めた番では、会話の `run_state` を問わずに受け付ける
理由: 開発者が始めた会話は、失敗と利用枠切れで止まってもバックグラウンドのタスクを止めない (本書「数の変わり方」)。そのため、止まった会話で SDK が番を始めることがある。この番で断っても受け付けても、番が `success` で終われば会話は `idle` に戻り、止まった理由は次の指示か再開まで残る。画面は `run_state` で表示を決めるので、受け付ければ選択の画面が出て、開発者は答えられる。開発者が止めた会話は、止める操作を受けた印で断る
採らなかった案: `stopped`・`failed`・`usage_limited` の会話では断る (上のとおり断っても状態の食い違いは同じで、選択の画面が出ないだけになる)

決定: SDK が始めた番で割り込みに失敗したときは、止まった記録を書かず、割り込みを受けた印を割り込む前の値に戻す
理由: ランナーは、割り込みで止めようとした番を、指示を送った番の印で見分けて止まった記録を書く。同じ印は、再開と作業場所の開き直しの判定も使う。SDK が始めた番にこの印を広げると、止まった会話で SDK が始めた番が動いているときの再開まで変わる。保留は割り込みの前に解いているので、番はそのまま終わる。割り込みを受けた印を残すと、番の終わりが割り込みとして扱われ、預けた指示が届かず、次の質問も断られる
採らなかった案: ランナーが指示を送った番と同じに、止まった記録を書く (上の理由)

### 届く前の指示と番の終わり

- 番が `success` で終わったとき、`queued_instructions` に行があれば、`position` の順に 1 通にまとめて届ける。`origin` が `child_merged` か `command_stopped` か `schedule` か `implementation` の行はまとめず、別の `user_message` として届ける (`features/merge-approval.md`「元の会話への知らせ」、`features/scheduled-tasks.md`「配達と管理の操作の順」、`features/design-implementation.md`「配達」)
- 画像を準備したあと、配達を確定するトランザクションの中で、控えた指示の ID・本文・画像 ID・順序・受付情報・相談コメント・ストック参照を照合する。一致したときだけ実行を開き、指示の削除と `user_message` の追加、`stock_items.sent_seq` の更新を行う。変わっていれば確定せずにトランザクションを抜け、現在の作業場所と最新の指示・画像でやり直す (DESIGN.md「トランザクション境界」)
- 番が `stopped` で終わったときは届けない (BR-088)。開発者が `queue/deliver` か、指示の送信で届ける
- 発言の取り消しで中断した番の後も届けない。`stopped` と同じに扱う (本書「送った発言の取り消し」)
- SDK の `priority` は使わない。届けるのは番の終わりを受けてからだけにする (FEASIBILITY.md「PoC 結果 > agent-sdk-interrupt」)

### バックグラウンドのタスクの数

ランナーは会話ごとに、バックグラウンドのタスクを 1 件ずつ持つ。そこから、待っている数を `conversations.background_tasks` に、内訳を `conversations.background_wait` に書く。AI がサブエージェント・Monitor・バックグラウンドのコマンドの終わりを待って番を終えた会話を、作業の無い会話と区別するためである。数は本書「ランナーの再起動」と `features/inbox.md`「番を終えた会話の裏の作業」が読む。内訳は `features/work-monitor.md`「裏の作業を待つ会話の表示」と `features/inbox.md` が読む。

#### タスクの持ち方

最後に受けた `background_tasks` の集合 (SDK の `background_tasks_changed`) の各タスクを、次の値で持つ。集合は受けるたびに置き換える。

| 値 | 取り方 |
| --- | --- |
| ID | 集合の `task_id` |
| 種類 | 集合の `task_type` と `subagent_type` |
| 親 | 集合の `parent_task_id`。集合に無い ID は、`task_started` の `parent_task_id` でさらにたどり、いまの集合にある祖先が見つかれば、その祖先を親とする。見つからなければ親が無いものとして扱う (SDK の型の説明が、終わった親や前景の親を指すことがあるとしているため)。例: 裏のサブエージェントが起動した入れ子のサブエージェントが、コマンドを裏へ移したとき、そのコマンドの親はその入れ子のサブエージェントである |
| 起動の時刻 | そのタスクが集合に入ったときのランナーの時計。集合から外れて入り直したタスク (続きを頼んだサブエージェント) は、入り直した時刻にする |
| 最後の活動の時刻 | 起動の時刻から始め、下の「活動」を受けるたびにいまの時刻にする |
| 生きているか | 下の「生きているかの判定」で決める |

- `ambient` が真のタスクは持たない。Agent SDK が活動ではないとするタスクで、AI はその終わりを待たない。集合に残ったまま `ambient` が真に変わったタスクは、集合から外れたタスクと同じに扱う
- 親があるタスクは、数にも内訳にも入れない。そのタスクの活動は、そのタスク自身と、親をたどったすべての祖先の活動にする。例: 裏で動くサブエージェントが、自分の中で Bash を裏へ移したとき、その Bash はサブエージェントの一部として扱う。親が先に集合から外れると、子は親の無いタスクになり、自分の最後の活動の時刻で判定される
- 親をたどるときは、集合の `parent_task_id` に加えて、`task_started` の `parent_task_id` (`background_task` の `parentTaskId`) も使う。集合に無い親 (終わった親や、この決まりを入れる前に前景で動かした親) の子の出力も、裏の祖先へ届けるためである
- 停止で止めたタスクの ID は、集合から外れるか、ランナーが次の指示か再開の文を送るまで覚え、そのあいだは集合に残っていても持たない (下の「数の変わり方」)。止めたあとも少しのあいだ集合に残るタスクを、持ち直さないためである。次の指示か再開の文で忘れるのは、AI が同じ ID のサブエージェントに続きを頼めるようにするためである

活動として受ける出力と、どのタスクの活動にするかは次のとおりである。

| 出力 | タスクの決め方 |
| --- | --- |
| サブエージェントの出力 (`parentToolUseId` がある出力。いまの設定で届くのはツールの実行と結果で、発言は届かない。DESIGN.md「既知の制約」) | `parentToolUseId` を引いたタスク (下の箇条書き) |
| `task_activity` (SDK の `task_progress`・`task_updated`・`tool_progress`) | `taskId` があればそのタスク。無ければ `parentToolUseId` を上と同じに引く |

- `parentToolUseId` は、`background_task` (`task_started` から写したもの) の `toolUseId` と、本書「サブエージェントの記録」が引く `agent_tool_use_id` の両方で引く。続きを頼んだ回の出力は、最初の起動の `tool_use_id` を持つためである
- `task_started` の `tool_use_id` と `parent_task_id` は、この引き当てと親をたどることにだけ使う。数は集合から数え、`task_started` からは数えない (下の決定)
- `task_activity` は `taskId` を先に見る。`taskId` があれば、会話の AI の `tool_progress` でもそのタスクの活動にする
- 引けない出力は、どのタスクの活動にもしない。`taskId` も `parentToolUseId` も無い出力 (会話の AI の出力) も活動にしない
- 活動の時刻はメモリーにだけ持ち、毎回は書かない。書く時期は下の「待っている内訳」に従う

#### 生きているかの判定

| 種類 (`task_type`) | 生きているとみなす条件 | 理由 |
| --- | --- | --- |
| `local_agent` / `local_workflow` | 最後の活動から 15 分以内 | 必ず終わる作業で、動いていれば出力か進み具合の知らせが届く |
| そのほか (`local_bash`、`monitor`、`mcp_task`、知らない値) | 反応なしにしていない。番の終わりと最後の活動の遅いほうから、番が動かない状態が 30 分続いたら反応なしにする | 開発サーバーや watch は終わらず、進み具合の知らせも届かない |

- 反応なしにしたタスクも、活動を受けたら生きているに戻す。`local_agent` と `local_workflow` は、活動を受けると最後の活動から 15 分以内に戻る
- そのほかの種類は、反応なしにしたあとは、番が動いても戻さない。戻すのは、そのタスクの `task_activity` を受けたときだけである。戻したタスクは、その活動の時刻から、番が動かないまま 30 分で再び反応なしにする
- 裏のサブエージェントが、自分の中で裏へ移したコマンドの終わりを、ツールを呼ばずに待つことがある。コマンドは活動を出さないので、このサブエージェントは 15 分を超えると反応なしになる。親が子のコマンドを待つあいだも数え続ける規則は設けない。サブエージェントが待つ道具 (Monitor や結果を読むツール) は活動として届くので、黙って待つ形はまれだからである
- 番が動いているかは、下の「番が動いている」の 2 つの間で決める

決定: サブエージェントとワークフローは、最後の活動から 15 分で反応なしにし、時間の上限を設けない
理由: Claude Code の Bash は、前景で 10 分まで動く。サブエージェントがその長さのコマンドを流すと、そのあいだ記録に残る出力が無い。#23 の実装のレビューでは、記録に残った出力の間隔は最長 605 秒だった。15 分は、この 10 分に API の応答の時間を足しても届かない長さである。終わらないサブエージェントは、開発者が待っている表示を見て止めれば足りる
採らなかった案: 10 分 (上の 605 秒の間隔で反応なしになる)。時間の上限を設ける (長いレビューが、動いているのに止まる)

決定: 反応なしにしたコマンドと Monitor は、番が動いても生きているに戻さない
理由: 戻すと、開発サーバーを残したまま番を終えた会話では、番の終わりのたびに 30 分の待ちがやり直しになる
採らなかった案: 番の終わりで戻す (上の理由で、止め忘れの知らせが 30 分ずつ遅れる)

#### 数の変わり方

`conversations.background_tasks` には、次の 2 つの数の和を書く。

- 生きているタスク: 持っているタスクのうち、親が無く、生きているもの
- 終わったタスク: 持っていた親の無いタスクのうち、集合から外れたもの。外れたより後に始まった番が終わるまで数える。反応なしのタスクが外れたときも数える

反応なしのタスクは数えない。

番が動いているのは、次の 2 つの間である。

- ランナーが指示を送ってから、その番の `turn_end` まで
- 指示を送っていない会話に `message_start`・`assistant_text`・`tool_use` のどれかが届いてから、`turn_end` まで。タスクの終わりで SDK が始めた番で、`run_state` は AI が質問か許可の確認を出すまで `idle` のままである (本書「エッジケースの決定」の 8)。サブエージェントの出力 (`parentToolUseId` があるもの) は、番の始まりに数えない。裏で動くサブエージェントの出力で、コマンドの 30 分の待ちが延びないようにするためである

| きっかけ | 数の変わり方 |
| --- | --- |
| 集合に、持っていないタスクが入った | 持つ。生きているタスクとして足す。終わったタスクとして数えていた ID なら、終わったタスクからは外す (続きを頼んだサブエージェント、`ambient` が偽に戻ったタスク) |
| 持っているタスクが集合から外れた | 終わったタスクとして数える |
| 活動を受けた | 反応なしのタスクが生きているに戻れば足す |
| `local_agent` / `local_workflow` の最後の活動から 15 分たった | そのタスクを反応なしにし、数から外す |
| そのほかの種類のタスクで、番の終わりと最後の活動の遅いほうから、番が動かない状態が 30 分続いた | そのタスクを反応なしにし、数から外す。タスクごとに判定する |
| `turn_end` を保存した | その番が始まる前に終わったタスクを外す。番の途中で終わったタスクは残す。`turn_end` と同じトランザクションで書く |
| 終わったタスクだけが残り、番が動いていない状態が 60 秒続いた | 終わったタスクを外す。反応なしのタスクがあっても、この待ちは同じに数える |
| 開発者がコマンドを 1 件止める操作 | そのコマンドを手放し、終わったタスクとして数える。ほかのタスクの数は変えない (`features/background-commands.md`) |
| 会話全体を止める開発者の停止の操作と割り込み (会話の種類を問わない) | Port の停止がタスクも止める。すべて手放して 0 にする |
| 実行を閉じた (手放す、接続先・モデルの切り替えで開き直す、出力の読み取りの失敗、会話を完了にする・取り下げる・削除する) | すべて手放して 0 にする |
| ランナーの終了の合図で実行を閉じた | 変えない。次の起動で、本書「ランナーの再起動」が読む |
| ランナーの再起動 | 0 にする (本書「ランナーの再起動」) |

- `stopped` を書くときに、バックグラウンドのタスクも止まるなら、止める前に持っていた親の無いタスクと終わったタスクの数を `stopped` の `background_tasks` に入れる。反応なしのタスクも数える。0 なら省く。再開の文に足す文を決めるためである (本書「ランナーの再起動」)
- タスクも止まる `stopped` には、数によらず `tasks_stopped: true` を入れる。前景のタスクは数に入らないので、数だけでは止まったかを画面が決められないためである
- タスクも止まるのは、`reason` が `user` の `stopped`、実行を閉じたあとに書く `stopped`、割り込みでタスクを止めたあとに書く `stopped` である。最後のものは、割り込みが成功してから次の指示を受理できなかったときに書く。割り込み自体が失敗したときはタスクが動き続けるので、入れない。失敗と利用枠切れでは、タスクが動き続けるので入れない。動いているタスクを、止まったと AI に伝えないためである
- 数を書き換えたら、`conversation_parts` (`background_tasks`) を知らせる (本書「ランナーからの知らせ」)。内訳も同じに書き換えたときは、1 件の知らせの `parts` に `background_tasks` と `background_wait` を並べる。画面のサーバーは、`conversation:<id>` の `changed` と、`inbox` の `changed` を配信する
- 15 分・30 分・60 秒の待ちと活動の時刻は、メモリーにだけ持つ。再起動では数を 0 にするので、待ちを引き継がない

決定: 数を書き換えたときも、画面のサーバーへ知らせる
理由: 一覧は、数が 1 以上の `idle` の会話を作業中に置く (`features/inbox.md`「番を終えた会話の裏の作業」)。終わったタスクだけが残って 60 秒たったときは、数だけが変わり、内訳もタスクの集合の記録も変わらない。知らせないと、画面のサーバーは一覧を読み直さず、その会話は作業中に残り、指示待ちの通知も出ない
採らなかった案: 画面のサーバーが時計で一覧を読み直す (60 秒の待ちの起点は、ランナーのメモリーにしかない)

決定: 持っているタスクは `background_tasks_changed` の集合から決め、`task_started` からは数えない
理由: `task_started` は、呼び出したツールが終わりを待つ前景のタスクでも届く。前景のタスクには終わりの知らせが来ないことがあり、数が 0 に戻らなくなる。SDK は、始まりと終わりの知らせを組にせず、集合を置き換えて数えるよう求めている
採らなかった案: `task_started` の `is_backgrounded` で前景を外す (あとで裏へ移ったタスクを `task_updated` でも追う必要があり、知らせの順も決まっていない)

決定: 終わったタスクは、外れたより後に始まった番が終わるまで数える
理由: タスクが終わると、Agent SDK は指示を待たずに AI の番を始める (DESIGN.md「既知の制約」)。この番はランナーの指示から始まらないので、`run_state` は AI が質問か許可の確認を出すまで `idle` のままになる。外れた時点で数から外すと、この番のあいだの会話が作業の無い会話に見え、再起動で止まった扱いにならない。番の途中で終わったタスクの知らせが、次の番で扱われることもあるので、その番の終わりでも外さない
採らなかった案: SDK が始めた番の始まりを記録に書き、`run_state` を `working` にする (記録の種類と会話の行が増える。タスクの終わりから番の始まりが届くまでの間は、やはり作業の無い会話に見える)

決定: 終わったタスクだけが残って 60 秒、番が動かなければ数から外す
理由: 数が 0 に戻らないと、その会話は一覧の作業中に残り、指示待ちの通知も出ない (`features/inbox.md`「番を終えた会話の裏の作業」)。60 秒は、SDK が番を始めなかったときの取りこぼしを拾う。番の途中で終わり、同じ番で知らせも扱われたタスクは、番の終わりから 60 秒は数に残る。そのあいだの再起動では、動いている作業が無くても止まった扱いになり、再開の文に 1 文が足される
採らなかった案: 外さない (会話が一覧の作業中に残り続ける)

決定: 反応なしのタスクは、手放さずに持ち続ける
理由: 反応なしにしたサブエージェントが、長いコマンドのあとで出力を再び出すことがある。手放すと、そのサブエージェントが動いていても数えられない
採らなかった案: 反応なしにしたタスクの ID を覚え、二度と数えない (上の理由で、動いているサブエージェントが数に入らない)

#### 会話の待ちの状態

番が動いていない会話は、持っているタスクで次の 3 つに分かれる。番が動いている会話は「作業中」である。

| 状態 | 条件 | 数 (`background_tasks`) |
| --- | --- | --- |
| 裏の作業を待っている | 生きているタスクがある | 1 以上 |
| 裏の作業が反応しない | 親の無いタスクを持っているが、どれも生きていない | 0 (終わったタスクがあれば 1 以上) |
| 番を終えた | 親の無いタスクを持っていない | 0 (終わったタスクがあれば 1 以上) |

画面は、前の 2 つの状態で待っている内訳を出す (`features/work-monitor.md`「裏の作業を待つ会話の表示」)。画面は `run_state` と内訳だけで分けるので、SDK がタスクの終わりで始めた番のあいだも、`run_state` が `idle` でほかのタスクが残っていれば、待っている内訳を出す。

#### 待っている内訳

ランナーは、親の無い持っているタスクの内訳を `conversations.background_wait` に JSON の文字列で書く。持っているタスクが無ければ null にする。

```ts
type BackgroundWait = {
  tasks: {
    kind: "subagent" | "workflow" | "command" | "monitor" | "other"; // task_type が local_agent / local_workflow / local_bash / monitor / そのほか
    alive: boolean; // 生きているか
    started_at: number; // 起動の時刻 (Unix ミリ秒)
    last_activity_at: number | null; // 最後の活動の時刻 (Unix ミリ秒)。subagent と workflow だけ。ほかは null
  }[]; // 起動の時刻の順
};
```

- 書くのは、持っているタスク・種類・生きているかのどれかが変わったときと、どれかのタスクの最後の活動の時刻が、前に書いた値から 60 秒以上進んだときである。数と同じに変わるときは、数と同じトランザクションで書く
- 書いたら、`parts` に `background_wait` を含む `conversation_parts` を知らせる (本書「ランナーからの知らせ」)。数も同じに書き換えたときの知らせ方は、本書「数の変わり方」に従う。画面のサーバーは、`conversation:<id>` の `changed` と、`inbox` の `changed` を配信する
- 停止・実行を閉じる・再起動で数を 0 にするときは、null にする
- 終わったタスクは内訳に入れない。終わったタスクだけが残る会話の内訳は null である

決定: 最後の活動の時刻は、前に書いた値から 60 秒以上進んだときだけ書く
理由: サブエージェントのツールの実行と結果、進み具合の知らせは、多いときは 1 秒に何度も届く。そのたびに書くと、書き込みと一覧の読み直しが出力の数だけ起きる。画面は経過を分の単位で出すので、60 秒の遅れは表示に出ない
採らなかった案: 出力のたびに書く (上の理由で、一覧の読み直しが絶えず起きる)

#### タスクの集合の記録

ランナーは、持っているタスク、そのどれかの生きているか、起動したツールの ID が変わったときに、会話の記録 `background_tasks` を書く。集合と判定の結果を後から確かめるためである。この記録は会話の本文と未読には使わない (`features/recap.md`)。

```ts
type BackgroundTasksRecord = {
  tasks: {
    task_id: string;
    task_type: string;
    subagent_type: string | null;
    parent_task_id: string | null; // 集合の parent_task_id。無ければ null
    description: string;
    counted: "alive" | "unresponsive" | "child" | "ambient" | "stopped"; // 生きている / 反応なし / 親がある / ambient / 停止で止めた
    started_at: number | null; // 持たないタスク (ambient・停止で止めた) は null
    last_activity_at: number | null; // 同上
    tool_use_id: string | null; // そのタスクを起動したツールの実行の tool_use_id。分からなければ null。古い記録には無い
  }[]; // 受けた集合の全体
};
```

- SDK の `background_tasks_changed` を受けたときは、変わらなくても書く。受けた集合を残すためである
- 活動の時刻が進んだだけでは書かない
- `tool_use_id` は、`task_started` の `tool_use_id` から作った引き当て (`launches`) を逆に引いて入れる。複数の起動があるタスクは、最後の起動の `tool_use_id` とする
- `task_started` は、集合の知らせより後に届くことがある。そのときも、ID が変わったことで記録を書き直し、届いた `tool_use_id` を入れる。コマンドの詳細で、記録の ID から起動したツールの実行をたどれるようにするためである (`features/background-commands.md`「コマンドの束ね方と状況」)
- この記録の保存では、`conversations.last_activity_at` を変えない。一覧の並びと経過 (`features/inbox.md`) は開発者が見る更新で決めるので、タスクの判定が変わっただけで会話を上へ動かさないためである。`last_seq` は進める

#### バックグラウンドのコマンドの終わり

ランナーは、バックグラウンドのコマンド (`task_type` が `local_bash` のタスク) が終わったときに、会話の記録 `background_command_ended` を書く。`features/background-commands.md` の一覧と詳細が、終わりの状態を出すためである。

```ts
type BackgroundCommandEnded = {
  task_id: string;
  status: "completed" | "failed" | "stopped"; // 終わりの知らせの status。1 件止めたときは stopped
};
```

- 実行の土台は、受けた集合に現れたタスクの ID と種類を、実行を閉じるまで覚える。集合から外れたあとに `task_notification` が届いても、種類を引けるようにするためである
- SDK の `task_notification` を受けたとき、そのタスクがこの覚えに `local_bash` としてあれば、`subagent_ended` は書かずにこの記録を書く
- 開発者がコマンドを 1 件止める操作が成功したときも、その場で status が `stopped` のこの記録を書く。あとから同じタスクの `task_notification` が届いても、二重には書かない
- 実行を閉じてバックグラウンドのタスクを手放すときは、動いていた `local_bash` のタスクごとに status が `stopped` のこの記録を書く。手放す契機は、手放す操作、接続先・モデルの切り替え、出力の読み取りの失敗、取り消しの作り直し、実行の失敗である
- ランナーの終了の合図で実行を閉じるときは書かない。次の起動で `stopped` (`restarted`) が書かれ、止まる点になるためである
- 同じタスクの終わりは 1 回だけ書く。`sdk_uuid` を `command_ended:<task_id>` にして、保存済みの記録と照合する
- この記録では `conversations.last_activity_at` を変えず、`last_seq` は進める
- この記録は会話の本文・未読・番の始まり・定期レポートの材料に使わない (`features/background-commands.md`)
- サブエージェントの終わりの記録 (`subagent_ended`) とは別にする。サブエージェントの回の記録と混ざらないようにするためである

### 配信 (`/ws`)

画面のサーバーは、ランナーの知らせと自分の書き込みを受けて、購読している接続へ配信する。1 件の形と接続範囲は DESIGN.md「横断規約 > 配信」参照。メッセージの形は `src/shared/ws.ts` の Zod のスキーマが正本である。

画面から送るメッセージは次の 4 つである。

```ts
type ClientMessage =
  | { op: "subscribe"; topic: string; after?: number; ack?: true } // after は最後に受け取った seq
  | { op: "unsubscribe"; topic: string }
  | { op: "shown"; topics: string[] } // いずれかの分割ウィンドウか右のウィンドウに出している対象の topic をすべて
  | { op: "visibility"; visible: boolean }; // ページが見えているか (document.visibilityState)
```

`topic` の一覧と、つなぎ直したときの扱いは次のとおりである。

| `topic` | 配信する `type` | `seq` の意味 | つなぎ直したとき |
| --- | --- | --- | --- |
| `inbox` | `subscribed` (購読の受付)、`changed` (`conversation_ids`、`project_ids`) | 画面のサーバーの中の通し番号 | 画面が API で読み直す |
| `conversation:<id>` | `event` (記録の 1 行。`tool_result` は `content` を省き `lines` を入れた形。「会話の記録の種類」)、`delta`、`output_tokens` (`tokens`、`decode`)、`state` (`run_state`、`stop_reason`、`resets_at`)、`changed` (`parts`)、`resync` (`last_seq`) | `event` は記録の `seq`。ほかはその時点の `last_seq` | `after` より後の `event` を順に再送する。`state` と `changed` の分は画面が API で読み直す |
| `improvements` | `changed` (`improvement_ids`) | 画面のサーバーの中の通し番号 | 画面が API で読み直す |
| `app` | `notification` (通知)、`notification_dismissed` (消した通知)、`runner` (`connected`)、`settings_changed`、`schedule_changed` (payload は `{}`)、`usage_windows` (payload は [GET `/api/usage/windows`](status-line.md#get-apiusagewindows) と同じ)、`ping` (死活確認) | 画面のサーバーの中の通し番号 | 画面が API で読み直す |

`conversation:<id>` の `changed` の `parts` は、次の値の配列である。

| `parts` の値 | 変わったもの | 出すプロセス |
| --- | --- | --- |
| `queue` | 届く前の指示 | ランナー、画面のサーバー (編集と取り消し) |
| `answers` | 送る前の回答 | ランナー、画面のサーバー (保存) |
| `draft` | 書きかけの入力 (`features/conversation.md`) | 画面のサーバー、復帰の書き換えを確定したランナー |
| `stock` / `threads` | ストック、スレッド (`features/stock-thread.md`) | ランナー、画面のサーバー |
| `timeline` | 計画・タスクの履歴・相談・定期レポート (`features/work-monitor.md`「タイムラインの更新」) | ランナー、画面のサーバー (ランナーとの再接続) |
| `status_line` | ステータスラインの値 (`features/status-line.md`) | ランナー |
| `background_tasks` | バックグラウンドのタスクの数 (本書「数の変わり方」) | ランナー |
| `background_wait` | 待っている内訳 (本書「待っている内訳」) | ランナー |
| `title` | 会話の題名。要約と開発者の変更で変わる (`features/conversation.md`「会話の題名」) | ランナー |
| `stage` | 開発者が始めた会話の工程 (`features/conversation-stage.md`「AI が知らせる工程」「開発者がステータスを変える」) | ランナー、画面のサーバー (完了・取り下げのときと、手動のステータスを変えたとき) |
| `merge` | マージ待ちの位置とマージの進み具合と失敗とマージ済み (閉じられなかった issue) と PR の自動マージの状態 (`features/merge-approval.md`「マージの進み具合と失敗の記録」「PR の自動マージの状態 (`prMerge`)」) | ランナー、画面のサーバー (完了・取り下げのときと、手動のステータスを変えたとき) |
| `workspace` | worktree の準備の状態と段階 (`features/worktree-preparation.md`「進み具合と注意」) | 画面のサーバー |

- 知らせ `conversation_parts` の `pull_requests` (会話に結びついた PR の状態) を受けた画面のサーバーは、`inbox` の `changed` と、`conversation:<id>` の `changed` (`parts` に `stage`) を出す。PR の状態で会話の工程が変わることがあるので、開いている会話の作業中の表示に工程を読み直させる (`features/conversation-stage.md`「PR の確認」)

`app` の `notification` と `notification_dismissed` の `payload` の形は `features/notices.md`「配信」が正本である。

- 一覧、ツリー、プロジェクトの画面は `inbox` を購読する。`changed` を受けたら、表示している一覧を API で読み直す
- 改善案の画面、左のツリー、スマホの一覧は `improvements` を購読する。`changed` を受けたら、`GET /api/improvements` で読み直す (`features/improvements.md`「一覧のツリーの件数」)。改善案の画面が開いているあいだだけ、まだ消費していない会話の数の store が `inbox` も購読し、`changed` を受けたら数だけを `GET /api/improvements/unconsumed-conversations` で読み直す (`features/improvements.md`「画面 (PC)」)。左のツリーとスマホの一覧の件数の store は `inbox` を購読しない
- 改善案の進捗の画面は `improvements` と `app` を購読し、`changed` か `settings_changed` を受けたら、`GET /api/improvements/progress` で読み直す (`features/improvements.md`「改善案の進捗の画面 (PC)」)
- 定期タスクの一覧と詳細の画面、会話の画面、一覧のボードは `app` を購読し、`schedule_changed` を受けたら、それぞれの API (`GET /api/schedule/tasks`、`GET /api/conversations/:id`、`GET /api/inbox` など) で読み直す (`features/scheduled-tasks.md`「配信と更新」))
- `inbox` の購読要求に `ack: true` があれば、サーバーは購読を登録してから、要求した接続だけに `subscribed` を返す。`payload` は `{}` とする。受付の確認と所属変更の扱いは `features/workspaces.md`「読み込みと配信の順」に従う
- 画面のサーバーは、ランナーの `project` の知らせを受けるたびに、`inbox` へ `changed` を出す。`conversation` と `conversation_parts` の知らせでは、次の表で `inbox` の `changed` を出すかと、通知の再計算をするかを決める。`conversations_deleted` では、常に消した会話の ID とプロジェクトの ID を付けて出す

  | 知らせ | `inbox` の `changed` | 通知の再計算 |
  | --- | --- | --- |
  | `conversation` で、`run_state` がその会話の前の `conversation` の知らせと違う | 出す | する |
  | `conversation` で、`type` が作業の記録 (`assistant_text`・`tool_use`・`tool_result`・`diff`・`subagent_started`・`subagent_ended`・`background_command_ended`) | 出さない | しない |
  | `conversation` で、上のどれにも当たらない | 出す | する |
  | `conversation_parts` で、`parts` が `timeline` だけ、または `parts` が空 | 出さない | しない |
  | `conversation_parts` で、通知に関係する `parts` (`answers`・`threads`・`background_tasks`・`background_wait`・`stage`・`pull_requests`・`merge`) を含む | 出す | する |
  | `conversation_parts` で、上に当たらない (`timeline` と通知に関係しない `parts` (`queue`・`stock`・`draft`・`status_line`・`title`・`workspace`) だけ) | 出す | しない |
  | `conversations_deleted` | 出す (`conversation_ids` と `project_ids` を付ける) | する |

- 表は、ランナーの知らせと、画面のサーバーが `conversation_parts` の知らせとして出すもの (下書きの保存、届く前の指示の編集と取り消し、ストックの変更、空の `parts` の知らせ) の両方に当てはまる。画面のサーバーが自分で `inbox` の `changed` を出す書き込みでは、今までどおり通知を再計算する。対象は、完了・取り下げ・削除、プロジェクトの設定、worktree の削除、worktree の準備の状態の変化である。既読の位置を進めたときは、通知を再計算しない
- 通知に関係する `parts` を残すのは、次の理由による。`background_tasks` は、終わったタスクが 60 秒で数から外れる経路では記録の知らせが出ず、`conversation_parts` (`background_tasks`) だけが届く。その知らせで、作業中から指示待ちに変わった通知を出す。`background_wait` は、待っている内訳の生きているタスクでセクションが変わる。`threads` は、スレッドを閉じるときに `conversation_parts` (`threads`。親には `stock` も並ぶ) を出すので、閉じたスレッドの通知の取り下げが再計算に頼る。`stage`・`merge`・`pull_requests` は、会話の工程・マージの状態・PR の段階でセクションと通知の契機が変わる。`answers` は、質問に答えると判断待ちの質問が減ってセクションが変わる
- 通知に関係しない `parts` は、一覧の行のセクションと理由を変えない。`title` は通知を作るときにだけ使い、記録した通知の題名は作り直さない。`workspace` は行の状況の文 (通知の本文) を変えうるが、worktree の準備の状態を変えた処理が自分で `inbox` の `changed` を出して通知を再計算するので、`conversation_parts` (`workspace`) だけでは再計算しない
- `conversation:<id>` の `changed` は、`parts` が何であっても今までどおり出す

決定: 通知の再計算は、通知に関係する `parts` の知らせのときだけ行い、通知に関係しない `parts` の知らせでは行わない。
理由: 一覧の行のセクションと理由は、通知に関係しない `parts` では変わらない。通知の再計算はプロジェクトの会話をすべて読み直すので、省くと一覧の読み直しのたびのサーバーの処理が減る。
採らなかった案: 通知の再計算を 100ms のタイマーでまとめる (1 ターンの再計算の回数をさらに減らせる)。ただし、判断待ちや指示待ちに入って 100ms 以内に元に戻る遷移で通知が出なくなり、通知を遅らせない決まり (`features/inbox.md`「一覧のセクション分け」の番の終わりの判定の決定) に反する。`parts` が空の知らせでも `inbox` の `changed` を出す (今まで出しておらず、一覧の読み直しを増やす)。

決定: 既読の位置を保存したときは通知を再計算せず、一覧の行の区分が `working` のときは `inbox` の `changed` も出さない。
理由: 通知の判定は読んだ位置で変わらない (読んだ直後に判定し直しても、候補も既存の通知も変わらない)。通知の再計算はプロジェクトの会話をすべて読み直すので、省くと会話を見ているあいだの読み位置の保存のサーバーの処理が減る。実行中の会話は一覧の区分が `working` で未読の印が付かず、読んでも一覧の行が変わらないので、`changed` を配ると一覧を読み直すだけになる。
採らなかった案: 既読の位置の保存をクライアントで間引く (読み位置は端末の間で共有する事実で、会話を離れたときにも保存するため、保存の回数は変えられない)。

- 作業の記録が変えるのは、一覧の最後にしたこと・未読の印・実装の進捗だけで、カラムと記号は変えない。これらは画面が 5 秒ごとに読み直して替える (`features/inbox.md`「開いたままの更新とカーソルの追従」)。画面のサーバーは、会話ごとに最後に受けた `run_state` を覚えておく。再起動の後に初めて受けた知らせは、`run_state` が変わったものとして扱う
- 画面のサーバーが自分で一覧の行を変える書き込み (完了・取り下げ・削除、プロジェクトの設定、worktree の削除、worktree の準備の状態の変化) をしたときも、`inbox` へ `changed` を出す
- 既読の位置を進めたときは、その会話の一覧の行があり (`placement` が null でなく)、その区分が `working` でないときだけ `inbox` へ `changed` を出す。読んでいた位置だけを保存したときは何も出さない。終了した会話は行が無く、`working` の行は未読の印が付かず、読んでも行の表示が変わらないためである。区分は、一覧の行を組み立てるときと同じ判定を、その会話と子のスレッドの行に当てて決める。スレッドの既読が進んだときは、`threadRead(parentId)` で、通知を再計算せずに親の会話について `inbox` へ `changed` を出し、`conversation:<親>` へ `changed` (`parts` に `threads`) を出す。親の会話の区分が `working` のときも出す (親のカードはどのカラムでもスレッドの回答の件数を出す)。どちらのときも通知は再計算しない
- `inbox` の `changed` に `project_ids` を付けるのは、プロジェクトの設定を書いたときと、worktree を消したときと、worktree の準備の状態を変えたときである
- 画面のサーバーは、通常のターミナルでシェルを開いたときと、シェルが終わったときも、`inbox` へ `project_ids` 付きの `changed` を出す。ツリーのターミナルの行が変わるためである (`features/worktree-terminal.md`「ターミナルの持ち方」)
- 再送は 1 回の購読で 1,000 件までとする。超えるときは再送せずに `resync` (`last_seq`) を送り、画面は API で記録を読み直す
- 配信する `event` と再送する `event` の `tool_result` は、`content` を省いて `lines` を入れた形にする (「会話の記録の種類」)。結果の文字は画面が `GET /api/conversations/:id/events/:seq/content` で読む
- 画面は `event` の `seq` が飛んだら (受け取った最大の `seq` + 1 でない)、間の分を API で読み直す
- 画面は `delta` の文字を、会話の末尾の書きかけの発言として逐次出す (`features/buffer-ui.md`「末尾の区画」)
- `delta` は再送しない。画面は、その会話の次の `assistant_text` (`parent_tool_use_id` が空のもの) か `turn_end` の `event` が届いたら、書きかけの表示を消す。サブエージェントの発言では消さない。会話の AI が書いている途中に、裏のサブエージェントの発言が届くためである。ランナーが持つ書きかけの文も同じ規則で捨てる
- `output_tokens` も再送しない。画面は、会話を開いたときとつなぎ直したときは、次の `output_tokens` が届くまでトークンの数と出力の速さを出さない (`features/work-monitor.md`「作業中の会話の表示」)
- 接続範囲を通った端末に、購読した対象の変更を配信する。対象が存在しない購読には何も配信しない
- 画面のサーバーは 20 秒ごとに `{ topic: "app", seq: <通し番号>, type: "ping", payload: {} }` を全接続へ送る。購読が無い接続にも送る。`seq` はほかの `app` の配信と同じ通し番号を使う。画面は受信時刻だけを更新し、通知の表示・API の読み直し・保存は行わない。最後の受信から 45 秒何も届かなければ接続を閉じてつなぎ直す
- 送り待ちが 8 MiB を超えた接続は、画面のサーバーが閉じる。画面はつなぎ直し、続きから受け取る
- 画面のつなぎ直しの間隔は、0.5 秒から倍にして 8 秒までとし、つながったら 0.5 秒に戻す
- 切れてから 3 秒つながらないとき、画面はつながらないことを表示する (表示は DESIGN.md「アプリシェル」)

ランナーとのつながりが切れていたあいだの分は、つなぎ直したときに、画面のサーバーが購読中の `conversation:<id>` を SQLite から読み、最後に配信した `seq` の続きを配信する。`inbox` と `improvements` には `changed` を、`app` には `runner` と、SQLite から読み直した `usage_windows` を送る。起動時の月枠と Fireworks の利用枠の消去は購読開始前のため、全接続への配信で反映する。
画面との接続を保ったままランナーとつなぎ直した場合も、サーバーは購読中の会話へ `changed` (`timeline`) を送る。定期レポートは会話の記録の再送では届かないためである。

画面は購読を送る前に、つなぎ先のデータベースを `GET /api/me` で確かめる。復元で置き換わったときの扱いは `features/operations.md`「復元」に従う。

#### いま見ているもの

画面は、次の対象を開いているあいだだけ、その `topic` を購読する。

- いずれかの分割ウィンドウか右のウィンドウに出している会話とスレッド (`conversation:<id>`)。右のウィンドウのスレッドとタイムラインを含む (`features/stock-thread.md`、`features/work-monitor.md`)
- ファイルの表示を開いている会話と、そのスレッド (`features/files.md`)

画面は、購読のうちいずれかの分割ウィンドウか右のウィンドウに出しているものの `topic` を、出すものが変わるたびに `shown` で送る。つなぎ直したときも、購読と一緒に送り直す。ファイルの表示のためだけの購読は `shown` に入れない。

画面のサーバーは、`visibility` が `true` の接続が `shown` で送った `conversation:<id>` を「いま見ているもの」とする。`features/inbox.md` は、通知を出さない判定 (BR-086) にこれを使う。

### Agent SDK を包む Port

ランナーは AI を呼び出す `AgentPort` に、実物か偽物を渡す。実物では `agent` に応じて Claude Code か Codex を呼び出す。保存済みの記録を読むための型と、これから実行できる型を分ける。

接続先とモデルは `features/agent.md`「エージェントとモデルの選び方」に従って決める。Claude Code の起動と再開、分岐には FEASIBILITY.md「PoC 結果」の Agent SDK の手順を使い、停止で `stopTask` を呼ぶタスクは本書「停止で止めるタスク」に従う。

```ts
interface AgentPort {
  open(params: OpenParams): AgentSession; // 新しい会話も再開も open で行う
  fork(sessionId: string, opts: { dir: string; agent: Agent; apiProvider: ApiProvider | null; codexImportTools?: boolean }): Promise<Result<{ sessionId: string }, AgentError>>;
  complete(params: CompleteParams): Promise<Result<Completion, CompleteError>>;
  commands(params: Pick<OpenParams, "cwd" | "agent" | "apiProvider" | "model" | "harness">): Promise<Result<Command[], AgentError>>;
  models(agent: Agent, apiProvider?: ApiProvider): Promise<Result<ModelInfo[], AgentError>>;
}
type Agent = "claude" | "codex";
type ApiProvider = "default" | "ollama-cloud" | "fireworks";
type ModelInfo = { id: string; displayName: string; isDefault: boolean; apiProvider: ApiProvider | null };
type CompleteParams = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  model: "small" | "medium" | "large";
  selectedModel: string | null; // Ollama Cloud と Fireworks で使うモデル ID。ほかは null
  system: string;
  prompt: string;
  title: string;
  purpose: string;
  conversationId?: string;
  signal?: AbortSignal;
};
type SubagentTokens = TokenUsage & { agent: "codex"; apiProvider: null; model: string | null };
type Completion = { text: string; model: string | null; usage: TokenUsage; finishReason: "stop" | "length" | null }; // 終了理由。stop は最後まで出力した、length は長さの上限で切れた、null は判別できない
type SavedSubagentMessage = { messageId: string; model: string | null; usage: TokenUsage | null };
interface SubagentHistory {
  read(sessionId: string, taskId: string, cwd: string): Promise<Result<SavedSubagentMessage[], AgentError>>;
}
type OpenParams = {
  agent: Agent;
  apiProvider: ApiProvider | null;
  codexImportTools?: boolean;
  sessionId: string; // Claude Code の新しい会話はランナーが作った UUID、再開は保存した session_id。Codex の新しい会話では使わない
  resume: boolean;
  resumeAt?: { sessionAt: string; dropsTurn: string; turnId?: string }; // 発言の取り消しで、会話を発言の手前から作り直す (本書「送った発言の取り消し」)。turnId は Codex の番の ID
  cwd: string;
  model: string | null; // 実行時のモデル。Ollama Cloud と Fireworks では既定を使うときも ID を渡す
  permissionMode: "bypassPermissions" | "default" | "acceptEdits" | "plan";
  appendSystemPrompt: string; // 追加の指示 (features/conversation.md「AI の実行の設定」)
  systemPromptSnapshot?: boolean; // false のとき、記録したシステムプロンプトを使わず要求ごとに作り直す (features/stock-thread.md「スレッドの AI への指示」、features/scheduled-task-chat.md)
  readOnlyTools?: { roots: readonly string[] }; // 改善案の AI のセッションで、読み取りと検索のツールだけを渡す (features/improvements.md「改善案の AI のセッション」)。roots は読み取りを許すパス (ディレクトリかファイル。個人の指示では対象のパス)
  effort?: string | null; // 実行の effort。Claude Code のクラウド接続でモデルの既定より高い effort を使うとき (features/agent.md「改善案の AI のセッション」)。Codex は呼び出し元から渡さず、アダプターが既定のモデルの supportedReasoningEfforts の最後の値を使う
  harness?: { path: string }; // 渡すハーネスのディレクトリ (features/harness.md「実行に渡すもの」)。ディレクトリが無ければ渡さない
  additionalDirectories?: string[];
  appTools: AppTool[];
  context: { conversationId: string; projectId: string }; // アプリのツールに渡す文脈。readOnlyTools を付けたセッションではアプリのツールを渡さないので使わず、改善案の id とプロジェクトの id を入れる (features/improvements.md「改善案の AI のセッション」)
  onQuestion(req: QuestionRequest): Promise<Record<string, string>>; // 回答がそろうまで保留する
  onPermission(req: PermissionRequest): Promise<{ behavior: "allow" } | { behavior: "deny"; message: string }>;
};
interface AgentSession {
  readonly output: AsyncIterable<AgentOutput>;
  send(msg: { text: string; images: { data: Buffer; mediaType: string }[]; uuid?: string }): void; // uuid は SDK の発言の uuid にそのまま渡す
  initialized?(): Promise<Result<void, AgentError>>; // 開いた実行の初期化が通ったか。発言の手前からの作り直しを SDK が断ると、その文で失敗を返す。持たない実装は通ったものとして扱う
  interrupt(): Promise<void>; // 前景のツールを止め、番を終わらせる。バックグラウンドのタスクも止める
  stopBackgroundTasks(): Promise<void>; // 番を止めずに、動いているバックグラウンドのタスクだけを止める
  stopBackgroundTask?(taskId: string): Promise<Result<void, AgentError>>; // 番を止めずに、バックグラウンドのタスクを 1 件止める (features/background-commands.md)
  taskOutput?(taskId: string): Promise<Result<{ output: string; totalBytes: number; truncated: boolean }, AgentError>>; // バックグラウンドのコマンドの出力の末尾を読む。読めないときは失敗を返す
  backgroundTerminals?(): Promise<Result<boolean, AgentError>>;
  hasActiveWork?(): boolean;
  commands(): Promise<Command[]>; // 開いている実行の supportedCommands()
  usageWindows(): Promise<Result<UsageWindowsAnswer, UsageWindowsError>>; // 利用枠の問い合わせ (features/status-line.md「利用枠の取り方」)
  close(): void;
}
type UsageWindowsAnswer = {
  available: boolean;
  fiveHour: UsageWindowAnswer;
  sevenDay: UsageWindowAnswer;
  monthly?: MonthlyWindow | null;
  observation?: number; // Codex の窓の写し方は features/agent.md「利用枠」
};
type UsageWindowAnswer = { percent: number | null; resetsAt: number | null } | null;
type MonthlyWindow = { percent: number; resetsAt: number };
type UsageWindowsError = AgentError & { retryAfterMs?: number; clearMonthly?: boolean; clearWindows?: boolean };
type Command = { name: string; description: string }; // name は先頭の / を含まない (例: "dev-spec"、"codex:review")。Codex ではスキルの名前
type AgentOutput =
  | { kind: "init"; sessionId: string; model: string; modelDisplayName: string | null; thinking: boolean | null; fast: boolean; plugins: { name: string; path: string; version: string | null }[]; pluginErrors: { path: string | null; message: string }[] } // plugins と pluginErrors は init の plugins と plugin_errors
  | { kind: "text_delta"; text: string; parentToolUseId: string | null }
  | { kind: "message_start"; parentToolUseId: string | null; messageId?: string; model?: string | null }
  | { kind: "output_chars"; characters: number; parentToolUseId: string | null }
  | { kind: "message_usage"; outputTokens: number; parentToolUseId: string | null; usage?: TokenUsage } // 1 つのメッセージの中の累計
  | { kind: "assistant_text"; uuid: string; text: string; parentToolUseId: string | null; apiError?: true } // apiError は API エラーの合成メッセージ
  | { kind: "context_usage"; model: string; tokens: number | null } // 主の発言の入力・キャッシュの作成・キャッシュの読み取りの和
  | { kind: "effort"; level: string | null } // Stop のフックの入力
  | { kind: "usage_windows"; fiveHour: UsageWindowAnswer; sevenDay: UsageWindowAnswer } // Codex の通知から得た窓
  | { kind: "tool_use"; uuid: string; toolUseId: string; name: string; input: unknown; parentToolUseId: string | null }
  | { kind: "tool_result"; uuid: string; toolUseId: string; isError: boolean; content: string; images: { mediaType: string; data: Buffer }[]; omittedImages: number; diff: DiffOutput | null; parentToolUseId: string | null }
  | { kind: "assistant_error"; error: string }
  | { kind: "prompt_started"; uuid: string; turnId?: string } // uuid を付けて送った発言を SDK が処理し始めた (本書「送った発言の取り消し」)。turnId は Codex の番の ID
  | { kind: "rate_limit"; status: "allowed" | "allowed_warning" | "rejected"; resetsAt: number | null; overageStatus: string | null; errorCode: string | null; rateLimitType: string | null; utilization: number | null; raw: unknown } // utilization は 0〜1
  | { kind: "background_task"; taskId: string; running: boolean; toolUseId: string | null; parentTaskId: string | null } // toolUseId と parentTaskId は task_started の値。ほかは null
  | { kind: "background_tasks"; tasks: { taskId: string; taskType: string; subagentType: string | null; parentTaskId: string | null; description: string; ambient: boolean }[] } // background_tasks_changed の集合。ambient が無ければ false
  | { kind: "task_activity"; taskId: string | null; parentToolUseId: string | null } // task_progress・task_updated・tool_progress。tool_progress は task_id が無ければ null
  | { kind: "subagent_started"; uuid: string; taskId: string; runId: string | null; toolUseId: string | null; background: boolean; description: string; subagentType: string | null; prompt: string | null } // task_type が local_agent の task_started
  | { kind: "subagent_ended"; uuid: string; taskId: string; runId: string | null; status: "completed" | "failed" | "stopped"; summary: string; usage: { toolUses: number; durationMs: number } | null; tokens?: SubagentTokens } // task_notification。tokens は Codex の写しだけが入れる (本書「サブエージェントの記録」)
  | { kind: "subagent_message"; parentToolUseId: string; messageId: string | null }
  | { kind: "turn_end"; subtype: string; usage: TokenUsage; model: string | null; usageByModel?: (TokenUsage & { model: string | null })[]; durationMs: number; apiDurationMs: number; contextWindows: Record<string, number | undefined>; fast: boolean; permissionDenials: number; terminalReason: string | null };
type TokenUsage = { inputTokens: number; outputTokens: number; cacheCreationInputTokens: number; cacheReadInputTokens: number };
```

`usageWindows()` は、利用枠ごとに使用率 `percent` と更新日時 `resetsAt` (Unix ミリ秒) を返す。`percent` は 0 以上の有限の数で、Fireworks は 100 を超えることがある (`features/status-line.md`「Fireworks」)。`available` が偽なら保存値を変えない。5 時間枠と 7 日枠では、枠が null なら保存値を消す。枠があっても使用率が null なら保存値を残す。月枠を返すときは使用率と更新日時の両方が必要である。Ollama Cloud で `available` が真のとき、`monthly` が null か省略されていれば、ランナーは月枠を消す。Fireworks で `available` が真のとき、`fiveHour` と `monthly` の両方が null なら保存値を消す。片方だけなら、分かる方だけを保存する。Fireworks の値が不正または欠けた窓は `null` で返し、その窓の前の値を消す (`features/status-line.md`「Fireworks」)。Fireworks で問い合わせた結果を返すときは `available: true` とし、`available: false` はキーが無いなど問い合わせないときだけにする。

Ollama Cloud への問い合わせに失敗したとき、ランナーは `UsageWindowsError` の `retryAfterMs` と `clearMonthly` を使う。`retryAfterMs` は失敗の応答を受けてから待つ時間 (ミリ秒) である。通常の問い合わせ間隔とこの待ち時間がともに経過した後、次の番の終了時に再試行する。`clearMonthly` が真なら、ランナーは保存した月枠を消す。Fireworks への問い合わせでは、HTTP の状態を先に判定し、成功した応答 (2xx) にだけヘッダーと本文の検査を当てる。失敗したときは、`UsageWindowsError` の `retryAfterMs` と `clearWindows` を使う。`clearWindows` が真なら、ランナーは保存した 5 時間の窓と月枠を消す。401 と応答の本文が読めないときは `err` で `clearWindows` を真にし、warn を出す。408、429、5xx、通信の失敗、時間切れ、3xx は `err` (`clearWindows` なし) で返して前回値を残し、warn を出す。`retryAfterMs` は 408 と 429 の `Retry-After` から決める。401 と 408・429 を除く 4xx、ヘッダーが無いか空かユーザーを特定できないとき、両方の窓が無いか不正なときは、`ok` で `available: true` と両方の窓 null を返す。このとき保存値を消し、warn を出さない。Fireworks の値が不正または欠けた窓は `null` で返し、その窓の前の値を消す。片方の窓だけ不正なときは、もう片方を保存する。401 を受けたら覚えたアカウントとユーザーの組を消し、408・429 と no plan の 4xx では組を残す。失敗の種類ごとの詳細は `features/status-line.md`「Fireworks」に従う。これらの項目は公開 API に含めない。

`SubagentHistory` は利用量の確定専用で、会話の実行を開かずに使える。ランナーの組み立てで、SDK の履歴を読む処理かテストの偽物を渡す。返すのは発言の ID、実際に使ったモデルと確定した値だけで、未確定の発言は `usage` を null とする。

`backgroundTerminals()` は、同じ Codex の実行で動いている裏の端末があるかを返す。照会できない場合は失敗を返す。`hasActiveWork()` は、番、まだ届いていない指示、動いているサブエージェントの有無を同期で返す。切り替えの直前にも呼び出す。

`models` は `features/agent.md`「モデルの一覧」に従う。`models("claude", "ollama-cloud")` のときだけ Ollama Cloud の候補を求める。`models("claude", "fireworks")` は外部に問い合わせず、固定の 1 件を返す。接続先を指定しない Claude Code の問い合わせでは、クラウドの一覧を取らない。ランナーはキーの有無から求めた利用可否を `apiProviders` に入れて返す。

次の表は Claude Code の実物 (`ClaudeAgentSdk`) での処理を示す。Ollama Cloud と Fireworks を使う実行では、下の共通処理に接続先の設定を加える。設定は `features/agent.md`「Claude Code から Ollama Cloud に接続する」「Claude Code から Fireworks に接続する」に従う。新規、再開、取り消し後の作り直し、候補の一覧取得、1 回きりの呼び出し、改善案の AI のセッションのいずれでも、その実行の子プロセスだけに設定を渡す。Codex の処理は `features/agent.md`「Codex の実行」に従う。

| 操作 | SDK での作り |
| --- | --- |
| 会話の開始 | `query({ prompt: <非同期の入力の流れ>, options })` で開く。`options.sessionId` に UUID を渡す。`conversations.session_id` は `init` を受けるまで空にし、受け取った識別子を保存する。`init` より前に失敗した実行は、新しい会話として開き直す |
| 再開 | `options.resume` に保存した `session_id`、`cwd` に `conversations.cwd` を渡す。許可の設定・アプリのツールは毎回同じものを渡す |
| 共通の `options` | `cwd`、`model` (`null` なら渡さない)、`permissionMode` (既定は `bypassPermissions` と `allowDangerouslySkipPermissions: true`)、`includePartialMessages: true`、`forwardSubagentText: true` (サブエージェントの発言を流させる。`features/subagent.md`)、`canUseTool`、`mcpServers`、`allowedTools` (`AppTool.autoAllow` が真のアプリのツール。`features/conversation.md`「AI に渡すツール」)、`settings` (`cleanupPeriodDays: 36500` と「Claude Code の実行でタイムラインを渡す」の `enabledPlugins`)。`OpenParams.harness` があれば `plugins` も渡す (`features/harness.md`「実行に渡すもの」)。Ollama Cloud の会話では `effort: "max"` も渡す (`features/agent.md`「Claude Code から Ollama Cloud に接続する」)。会話の実行では `settingSources` は渡さない (端末と同じ設定を読む) |
| 追加のディレクトリ | `OpenParams.additionalDirectories` があれば `options.additionalDirectories` に渡す。反映に失敗したときの会話で、2 つ目以降の改善案の作業場所を渡す (`features/improvements.md`「改善案の AI のセッション」)。Codex では、`thread/start` と `thread/resume` の `runtimeWorkspaceRoots` に `cwd` と合わせて渡す |
| 追加の指示 | `systemPrompt: { type: "preset", preset: "claude_code", append: <appendSystemPrompt>, ...(OpenParams.systemPromptSnapshot === false && { snapshot: false }) }` で、Claude Code のシステムプロンプトの末尾に足す。再開のたびに同じ文を渡す。`snapshot: false` のときは、会話で記録したシステムプロンプトを使わず、毎回作り直した文を送る (スレッドと定期タスクの編集の会話) |
| 指示の送信 | `{ type: "user", message: { role: "user", content }, parent_tool_use_id: null, origin: { kind: "human" } }` を入力の流れへ足す。画像は base64 の `image` ブロックにする |
| 停止 | `Query.interrupt()` を呼ぶ。続けて、最後に受けた `background_tasks_changed` の集合のタスクごとに `stopTask(taskId)` を呼ぶ。前景のツールは `Query.interrupt()` が止め、`stopTask` は呼ばない (下の「停止で止めるタスク」)。`stopTask` が失敗しても止める操作は失敗にせず、ログに残す |
| 発言の手前からの作り直し | `options.resume` に保存した `session_id`、`options.resumeSessionAt` に `resumeAt.sessionAt`、`options.resumeDropsTurn` に `resumeAt.dropsTurn` を渡して開く。`Query.initializationResult()` を待ち、失敗ならその文を返す。`session_id` は変わらない (同じ記録のファイルに枝分かれして追記される) |
| 発言の始まりの知らせ | `uuid` を付けて送った発言の `command_lifecycle` (`state` が `started`) を `prompt_started` にする |
| バックグラウンドのタスクだけを止める | 動いているバックグラウンドのタスク (最後に受けた `background_tasks_changed` の集合のうち、`ambient` が偽のもの) ごとに `stopTask(taskId)` を呼ぶ。`interrupt()` は呼ばない。番が終わったあとの会話で使うためである |
| バックグラウンドのタスクを 1 件止める | そのタスクの ID で `stopTask(taskId)` を呼ぶ。`interrupt()` は呼ばない。SDK は止めたタスクの `task_notification` (`status` が `stopped`) を流すが、その場ではモデルに渡さず (停止の通知はキューに残り、次の番が始まるまで届かない)、次の番も始めない。ランナーは止めたあとに、会話の AI へ知らせる発言を送る (`features/background-commands.md`「コマンドを止めたあとの AI への知らせ」) |
| バックグラウンドのコマンドの出力を読む | `getTaskOutput(taskId)` を呼び、`{ output, total_bytes, truncated }` を返す。この関数は Agent SDK 0.3.332 の実行時のオブジェクトにあり、公開の型定義に無い。実行時にメソッドの有無と戻り値の形を確かめ、無いか形が違えば失敗を返す |
| 分岐 | `forkSession(元の session_id, { dir: 元の cwd })`。失敗したら `dir` を外して呼び直し、すべてのプロジェクトのフォルダから記録を探す。Claude Code は記録を、会話を始めた作業ディレクトリのフォルダに置く。会話の作業ディレクトリが、そのフォルダと異なる場合があるためである。呼び直しも失敗したら、その文で失敗を返す。元の会話の履歴が成立していなければ 409 にする。返った ID は成立済みとしてスレッドの会話の行に保存し、最初の指示から `resume` で送る |
| 質問への回答 | `canUseTool` の `AskUserQuestion` を `onQuestion` が返すまで保留し、`{ behavior: "allow", updatedInput: { questions, answers } }` を返す。`onQuestion` が断ったら、その文で `{ behavior: "deny" }` を返す |
| 許可の確認 | `AskUserQuestion` 以外の `canUseTool` は、許可の扱いに関係なく `onPermission` に回し、開発者に確かめる。`allowedTools` に入れたツールは、SDK が `canUseTool` を呼ばずに許可する |
| サブエージェントの要求 | `canUseTool` の `options.agentID` があれば、`onQuestion` と `onPermission` に渡す要求の `fromSubagent` を真にする。ランナーは、番が動いていないときのサブエージェントの要求を断る (本書「質問と許可の確認を受け付ける番」) |
| Ollama Cloud の上限 | 各番の最初の主の要求で `features/status-line.md`「コンテキストの計算」に従って取得を始める。実行を開き直さない番も同じである。最後の主の応答に対応するモデルと番を照合し、`ClaudeAgentSdk` が `turn_end` を渡す前に `contextWindows` を組み立てる。両上限の小さいほうを実際のモデル ID に対応させ、片方でも不明なら空にする。生の SDK の値に戻さない |
| Fireworks の上限 | 上限を問い合わせない。最後の主の応答に対応するモデルと番を照合し、そのモデルの SDK の上限だけを実際のモデル ID に対応させて `contextWindows` を組み立てる。不明なら空にする |
| モデルの表示名と思考 | `init` を受けたら、「デフォルト」では `supportedModels()` から表示名を探す。Ollama Cloud と Fireworks では実行中のモデル ID を表示する (`features/status-line.md`「値の集め方」)。思考は `resolveSettings({ cwd })` の `alwaysThinkingEnabled` から決める。読み出しの失敗では該当する値を null にし、実行を続ける |
| effort | `options.hooks.Stop` にフックを 1 つ渡し、入力の `agent_id` が無ければ `effort.level` を `effort` の出力にする。フックは何も返さず、番の終わり方を変えない |
| サブエージェントを常に裏で動かす | `options.hooks.PreToolUse` に、名前が `Agent` か `Task` のツールのフックを 1 つ渡す。入力の条件で `updatedInput` を返す (下の「サブエージェントを常に裏で動かす」) |
| 「デフォルト」の利用量の問い合わせ | `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true })` を呼ぶ。関数が無いとき、例外のとき、10 秒で返らないときは失敗にする。`rate_limits_available` を `available` に、`rate_limits.five_hour` / `seven_day` の `utilization` と `resets_at` (ISO 8601 を Unix ミリ秒に直す) を写す |
| 候補の一覧 | 「候補の一覧の取り方」の表に従う |
| 一覧だけを取る呼び出し | `query` を、値を出さない入力の流れと、`cwd`、`permissionMode: "bypassPermissions"`、`allowDangerouslySkipPermissions: true` で開く。`params.harness` があれば、会話の実行と同じ `plugins` も渡す (`features/harness.md`「実行に渡すもの」)。`settings.enabledPlugins` は会話の実行と同じものを渡す。`supportedCommands()` を待ち、結果が返っても失敗しても `close()` する。指示を送らないので、AI の利用枠を使わず、会話の記録も作らない。30 秒で返らなければ `close()` して失敗にする。子プロセスは会話の実行と同じく `spawnClaudeCodeProcess` で起動し、PID を記録する (「ランナーの再起動」の後始末に入れるため)。PoC `agent-sdk-commands` |
| 1 回きりの呼び出し | `query` に `tools: []`、`persistSession: false`、`maxTurns: 2` と `title` を渡す。システムプロンプトの末尾に「この呼び出しではツールを使えない。ファイルの読み書きやコマンドの実行を試さず、渡された資料だけから答える」と足す (モデルがツールを呼ぼうとして断られても、次のターンで答えを返せるようにする)。「デフォルト」では `settingSources: ["user"]` にし (ユーザーの設定だけを読み、プロジェクトの設定と CLAUDE.md は読まない)、`model` と `effort` を渡さず、`~/.claude/settings.json` の `model` と `effortLevel` に従う。Ollama Cloud と Fireworks では `settingSources: []` にし、`selectedModel` と、`features/agent.md`「Claude Code から Ollama Cloud に接続する」に従った effort (題名は `medium`、それ以外は `max`) を使う。最後の発言の本文、`message.model` (不明なら null)、`result.usage` の 4 区分を返す。終了理由は、最後の主の発言の `message.stop_reason` を `stop` (`stop`、`end_turn`、`stop_sequence`) か `length` (`max_tokens`) に直して返す。取れないかほかの値なら null にする |
| 1 回きりの呼び出しの中断 | `CompleteParams.signal` があれば SDK の `options.abortController` と結び付ける。期限は呼び出し元の設計に従う (`features/conversation.md`「会話の題名」、`features/work-monitor.md`「概要と定期レポートの生成」、`features/lessons.md`「拾う列」「回」、`features/improvements.md`「ハーネスの差分の検査」)。改善案の AI のセッションの期限は `features/improvements.md`「改善案の AI のセッション」に従う |

ランナーは会話ごとに操作を順に処理し、同じ会話の実行を 2 つ開かない。最初の指示を送るときに `AgentSession` を開き、番が終わっても次の指示に使う。会話を手放すときや、作業場所、接続先、モデルが変わるときは実行を閉じる。古い実行の出力を読み終えてから、次の指示に合わせて新しい設定で同じ `session_id` を再開する。エージェント自体を替えたときの引き継ぎは `features/agent.md`「会話の設定」に従う。

ランナーは、配達と出力の記録の両方で worktree の共有排他を取る。共有排他の範囲は `features/worktree-terminal.md`「実装の配置」に従う。

- 配達: 作業場所を確かめる前に、worktree が消えた会話なら worktree を作り直す (`features/worktree-terminal.md`「消した worktree を作り直す」)。配達直前に、共有排他の中で作業場所を確かめ、検証で得た worktree の識別子を実行に使う。古い実行を閉じて出力の消費を待つ間は、共有排他を外す。待機後は作業場所と届く前の指示・画像を読み直し、終了中なら配達しない
- 出力の記録: worktree の片付けが共有排他を持っていて取れなければ、100 ms ごとに記録し直す。待つあいだは、その会話の出力を先へ読まない
- 出力の読み取りの失敗: `stopped` (`error`) を記録して実行を閉じる。この記録にも失敗したときは、ログに残して実行を閉じ、ランナーは動かし続ける。1 つの会話の記録の失敗で、ほかの会話の AI まで止めないためである。その会話は `working` のまま残り、ランナーの次の起動で `stopped` (`restarted`) になる (「ランナーの再起動」)

#### 停止で止めるタスク

Claude Code のアダプター (`ClaudeAgentSdk`) が `stopTask(taskId)` を呼ぶタスクは、次の表で決める。判定には、最後に受けた `background_tasks_changed` の集合を使う。`task_started` から写した `background_task` は前景のツールのタスクも含むので、使わない。Codex のアダプターは `stopTask` を使わず、`turn/interrupt` と残った端末の停止で止める (`features/agent.md`「Codex の実行」)。

| 最後に受けた `background_tasks_changed` の集合にある | 停止の操作 (`AgentSession.interrupt()`) | バックグラウンドのタスクだけを止める (`AgentSession.stopBackgroundTasks()`) |
| --- | --- | --- |
| あり (`ambient` が偽) | 呼ぶ | 呼ぶ |
| あり (`ambient` が真) | 呼ぶ | 呼ばない |
| なし | 呼ばない。前景のツールのタスクは `Query.interrupt()` が止める | 呼ばない |

- 停止の操作では、`Query.interrupt()` を呼んでから、上の表で呼ぶと決めたタスクに `stopTask(taskId)` を呼ぶ
- `Query.interrupt()` が失敗したときは、止める操作を失敗にする
- `stopTask(taskId)` が失敗したときは、その失敗をログに残し、止める操作は成功にする。番は `Query.interrupt()` で止まっているので、止めたあとに `stopTask` の失敗で操作を失敗にしない。すでに終わったタスクに `stopTask` を呼んで断られたときも同じである
- 「バックグラウンドのタスクだけを止める」でも、`stopTask` の失敗はログに残し、操作は失敗にしない
- 前景のタスクは `task_started` の `is_backgrounded` が偽で届き、集合に入らない。あとで裏へ移ったタスクは集合に入るので、そのときから `stopTask` の対象になる
- 写しの差分 (`mapSdkMessage`) に渡す前回の集合は、今までどおり `background_task` の出力で更新する。停止のあとに空にしない。停止の対象の判定には使わない

決定: `stopTask` の対象は `background_tasks_changed` の集合のタスクだけにする
理由: `stop_task` は背景のタスクを 1 件止める操作である (SDK の `perTaskStopAffordance` の説明)。前景のタスクは集合に無く、`Query.interrupt()` が止める。`task_started` の ID は前景のタスクの ID を含むので、`stopTask` の対象に使わない
採らなかった案: `task_started` の ID も `stopTask` に渡す (前景のタスクの ID を背景のタスクを止める操作に渡すことになる)

決定: 停止の操作で `stopTask` が失敗しても、止める操作は失敗にしない
理由: 止める操作の目的は番を止めることで、`Query.interrupt()` が成功すれば番は止まっている。止まったあとに `stopTask` の失敗で「止められませんでした」と出すと、利用者は止まったかを判断できない
採らなかった案: `stopTask` の失敗を止める操作の失敗にする (止まったのにエラーになる)

#### 改善案の AI のセッション

改善案の AI の呼び出しは、`OpenParams.readOnlyTools` を付けて `open` し、セッションを開いて行う。振る舞いの正本は `features/improvements.md`「改善案の AI のセッション」、エージェントごとの開き方は `features/agent.md`「改善案の AI のセッション」である。ここでは、Port とアダプターの間の契約だけを決める。

- `readOnlyTools` を付けた `open` では、アダプターは読み取りと検索のツールだけを渡す。Claude Code は、ツールの実行前に、対象のパスが `roots` の外なら断る。Codex は読み取りの範囲を強制できないため、作業場所を `cwd` にし、読み取り専用のサンドボックスと指示で `roots` の外を読まないようにする。作業場所には、個人の指示では対象のパスだけをチェックアウトする。エージェントごとの具体的な開き方は `features/agent.md`「改善案の AI のセッション」に従う
- アプリのツール、ハーネスのプラグイン、タイムラインは渡さない。`onQuestion` と `onPermission` は断る
- セッションの ID は、Claude Code では新しいときにランナーが作った UUID を `sessionId` に渡し、Codex では `init` で届くスレッドの ID を使う。`init` で届いた ID と実際のモデルをセッションの記録に書く
- ランナーは、セッションを開いたら `init` を待たずに最初の発言を送る。Claude Code は最初の発言を受け取るまで `system/init` を出さず、Codex は `open` のときに `init` を出すため、`init` は最初の発言を送った後にターンの出力として届く。再開の判定とセッションの記録は、呼び出しで最初の `init` だけで行う。2 回目以降の `init` は使わない。出力の形が合わずにやり直す 2 回目の番にも `init` が届くが、利用量のモデルは `turn_end` の `model` を使う。2 回目の `init` でモデルが変わっても、保存済みのモデルは更新しない。最初の `init` を受け取る前にターンが終わったときは、その応答は使わない。新規のセッションなら接続の失敗にし、再開したセッションなら再開できなかったものとして扱う。主の AI の発言は `parentToolUseId` が空の `message_start` から、次の同じ `message_start` か `turn_end` までとする。最後の主の AI の発言の `assistant_text` のテキストブロックを順につないだものを回答として使う。`turn_end` で応答の終わりを判定し、`assistant_error` と `rate_limit` は会話と同じ判定で失敗と利用枠切れを見分ける。`tool_use` と `tool_result` は使わない
- 会話の記録 (`conversation_events`) には書かない。利用量は、1 回の応答 (1 つの `turn_end`。ツールの実行を含む) の利用量を `completion_usage` に 1 行で書く。同じセッションでやり直したときは、応答ごとに 1 行書く (「アプリの AI 呼び出しの利用量の記録」)
- 再開は `resume: true` と保存した `sessionId` を渡して `open` する。最初の `init` が届く前にセッションが終わったか失敗したときは、再開できなかったものとして扱う。最初の `init` を受けて `initialized()` が失敗したときと、`init` で届いた実際のモデルが呼び出し元の保存したモデルと違うときも同じである。再開できなかったときは、呼び出し元が新しいセッションで 1 回だけやり直す。再開できなかったセッションには、最初の発言を送った後に閉じ、その応答は使わず、セッションの記録も利用量も書かない。再開できたときは、`init` で届いた実際のモデルを呼び出し元に渡す

#### 改善案の AI のセッションで読めるパスを確かめる

ランナーは、Claude Code で `readOnlyTools` を付けて開いた実行に、`options.hooks.PreToolUse` のフックを 1 つ渡す。`permissionMode: "bypassPermissions"` では `canUseTool` が通常は呼ばれない (設定の ask ルールで呼ばれたときは `onPermission` が断る) ため、フックでパスを確かめる。Codex ではこのフックを使わず、断らない (`features/agent.md`「改善案の AI のセッション」)。

| ツールの名前 | `tool_input` | フックが返すもの |
| --- | --- | --- |
| `Read` | `file_path` が文字列 | パスを解決した実際のパスが `roots` のどれかと同じか、その下なら何も返さない。そうでなければ `hookSpecificOutput` に `hookEventName: "PreToolUse"`、`permissionDecision: "deny"`、`permissionDecisionReason` (理由の文) を入れて返す |
| `Grep`・`Glob` | `path` が文字列か省略、`pattern` が文字列 | `path` (省略時は `cwd`) を解決した実際のパスで同じく確かめる。あわせて `pattern` を確かめ、絶対パスで始まるか `..` を含むときは断る |
| ほか | どれでも | 何も返さない |

- 相対パスは `cwd` から解決し、シンボリックリンクを解決して実際のパスを求める (`realpath`)。解決できないパスは断る
- `roots` の下かは、パスが `roots` のどれかと同じか、その下であることで確かめる。文字列の前方一致では確かめない (例: `/work/agents2` は `/work/agents` の下ではない)。`roots` には対象のパス (ディレクトリならそのディレクトリ、ファイルならそのファイル) を渡す
- 理由の文は「読める範囲の外のファイルは読めません。」とする
- 単体テストで、`roots` の下のパスは通り、外のパスと外を指すシンボリックリンクは断られること、前方一致の境界 (`/work/agents2`) と `pattern` に `..` や絶対パスを含むときに断られることを確かめる

#### Claude Code の実行でタイムラインを渡す

- 会話の新規起動・再開と候補の一覧取得で、実行と同じ `cwd` と設定元を `resolveSettings` に渡す。有効設定の `enabledPlugins` から `timeline@` に続くマーケットプレイス名を持つキーを集める
- 起動時の `settings.enabledPlugins` に、見つけた各キーと標準の `timeline@claude-timeline` を `false` で渡す。端末の設定とプラグインのファイルは変更しない
- 改善案の AI のセッションでは、`readOnlyTools` を付けた実行の `settingSources` (`["user"]` か `[]`) と `cwd` を `resolveSettings` に渡す。`["user"]` のときは、有効設定の `enabledPlugins` のキーをすべて集め、標準の `timeline@claude-timeline` と合わせて `false` で渡す。ユーザーのすべてのプラグインを止め、読み取りと検索のツール以外を持たせないためである。設定ファイルとプラグインのフックは `settings.disableAllHooks` を真にして止める (`options.hooks` で渡すパスのフックは動く)。`strictMcpConfig` を真にし、`mcpServers` を渡さず、起動後に `mcpServerStatus()` で MCP サーバーが無いことを確かめる。あれば指示を送る前に閉じて起動失敗を返す
- 設定を解決できないときは実行を開かず、既存の起動失敗の経路で理由を返す
- SDK の入力を空のまま開き、`mcpServerStatus()` を取る。タイムラインのプラグインの MCP サーバーが残っていれば、指示を送る前に閉じて起動失敗を返す
- 出どころが `plugin` で名前が `timeline` のサーバー、または名前が `plugin:timeline:timeline` のサーバーを確認する。無効の項目は除く。コマンドの名前は、プラグインを使わずに付けられるため、起動失敗の判定に使わない
- 判定が済むまで実行へ指示を流さない。設定の解決と状態の取得を合わせて 10 秒の期限を設ける。取得に失敗したか期限を過ぎたら実行を閉じ、従来の起動失敗の経路で知らせる
- 会話の実行には `features/agent.md`「エージェントごとのタイムラインの扱い」の `disallowedTools` を渡す。1 回きりの呼び出しはツールなしの設定で開く
- `AgentSession` は、主の AI のツール終了時に補足を返すための任意の窓口を受け持つ。ランナーが会話ごとの判定を渡し、Claude Code の `PostToolUse` はその判定で `additionalContext` を返す。フックの時点で分かるツール名・呼び出し ID と成否を判定にも渡す。フック内で会話への保存を待たない

| 外部の契約 | 確認元 |
| --- | --- |
| 起動前に設定元を合成し、実行に設定を渡す | [Claude Agent SDK TypeScript リファレンス](https://code.claude.com/docs/en/agent-sdk/typescript) の `resolveSettings` と `Options` |
| 端末用のプラグインを無効にした会話で、コマンドと MCP サーバーが初回入力前に消える | #98「タイムラインを Claude Code のプラグインに頼らず、アプリの機能として作れるかを調べる」の調査。Agent SDK 0.3.332 で確認 |
| ツール終了時の補足を次のモデル要求に届ける | [Claude Code Hooks リファレンス](https://code.claude.com/docs/en/hooks) の Add context for Claude |
| Claude Code の CLI は、最初のユーザーメッセージを受け取るまで `system/init` を出さない。再開したセッションでも同じである | Agent SDK 0.3.332 (Claude Code 2.1.332) の CLI を読み取り専用の引数で入力なしのまま動かして確認。最初のメッセージを送った後に `system/init` が出る |

#### サブエージェントを常に裏で動かす

ランナーは、Claude Code の会話の実行を開くたびに、サブエージェントの起動を常に裏で動かすフックを 1 つ渡す。AI が `run_in_background: false` を指定しても、サブエージェントは裏で動く。Codex のサブエージェントは常に裏で動く (`features/agent.md`「Codex の出力の写し方」)。

フックは `options.hooks.PreToolUse` に渡す。フックの入力の `tool_name` と `tool_input` から、返すものを次の表で決める。上から順に見て、最初に当てはまる行を使う。

| ツールの名前 | `tool_input` | `isolation` | `run_in_background` | フックが返すもの |
| --- | --- | --- | --- | --- |
| `Agent`・`Task` 以外 | どれでも | どれでも | どれでも | 何も返さない |
| `Agent`・`Task` | オブジェクトでない | どれでも | どれでも | 何も返さない |
| `Agent`・`Task` | オブジェクト | `remote` | どれでも | 何も返さない (すでに裏で動く) |
| `Agent`・`Task` | オブジェクト | `remote` でない | `true` | 何も返さない |
| `Agent`・`Task` | オブジェクト | `remote` でない | `true` でない (偽か省略) | `hookSpecificOutput` に `hookEventName: "PreToolUse"` と `updatedInput` を入れて返す。`updatedInput` は `tool_input` の全項目を写し、`run_in_background` を `true` にしたもの |

- `updatedInput` は実行前にツールの入力を置き換える。`tool_input` の全項目を写す。一部だけを返すと、ほかの項目が消える
- `permissionDecision` は付けない。プロジェクトの許可の設定に従って、書き換えた入力で確かめさせるためである
- 番が動いていないあいだに裏のサブエージェントが出した質問と許可の確認は断る (本書「質問と許可の確認を受け付ける番」)
- サブエージェントの中で起動するサブエージェントにも効くよう、フックの入力に `agent_id` があっても飛ばさない
- 会話の実行を開くとき (新規・再開・取り消し後の作り直し) に渡す。1 回きりの呼び出しは `tools: []` でツールを持たないため渡さない。候補の一覧取得は指示を送らずツールを呼ばないため渡さない
- サブエージェントの起動は受け付けられると結果が返り、会話の AI はサブエージェントの終わりを待たずに番の作業を進められる。番が終わったあと、サブエージェントが終わると SDK が新しい番を始める (本書「バックグラウンドのタスクの数」、DESIGN.md「既知の制約」)。会話は裏の作業を待つ `idle` の会話になる
- この決まりを入れる前の会話の記録には、前景の回が残る。画面はその記録も表示できる (`features/subagent.md`「この機能の前提」)

決定: サブエージェントを、AI の指定によらず常に裏で動かす
理由: Claude Code の `Agent` ツールは既定で裏で動く。AI が `run_in_background: false` を指定すると前景になる。公式の設定や環境変数で常に裏にする方法は無く、組み込みやハーネスのプラグインが配るサブエージェントの定義には `background: true` を一括で付けられない。`PreToolUse` フックの `updatedInput` は実行前にツールの入力を置き換え、サブエージェントの中の起動にも効く
採らなかった案: 追加の指示で AI に裏で動かすよう頼む (AI が従わないことがあり、必ずにはならない)。サブエージェントの定義に `background: true` を書く (組み込みやハーネスのプラグインの定義には書けず、前景のまま残る)。前景の起動を断り、AI に裏で呼び直させる (ツールの失敗とやり直しの往復が増える)

#### 候補の一覧の取り方

ランナーは、`GET /conversations/:id/commands` に、待たずに応答する。一覧を取るのに時間がかかるときは裏で取り、応答の `loading` を真にする。画面のサーバーとランナーのあいだの応答待ちは 10 秒で、指示を送る前の会話では Claude Code を起動して一覧を取るので、それより長くかかることがあるためである。

ランナーは会話ごとに一覧を覚え、プロジェクト・エージェント・接続先・実行時のモデルが同じ会話で共有する。待機中の呼び出しと直前の失敗も同じ組で管理する。組が変わった会話には、変更前の一覧も遅れて届いた結果も使わない。

表の上から順に、最初に当てはまる行を使う。

| 状況 | 応答 | ランナーが裏で行うこと |
| --- | --- | --- |
| その会話の実行が開いていて、`init` を受けている | 実行の `commands()` の一覧。`loading` は偽。`commands()` が失敗したら、この行を飛ばして次の行へ進む | 一覧を、その会話と、その組の一覧として覚える |
| その会話か同じ組の覚えた一覧がある | 覚えた一覧 (会話の一覧を先に使う)。`loading` は偽 | なし |
| 実行も覚えた一覧も無く、同じ組で直前の一覧取得が失敗していた | 500 `commands_failed` (`message` は「スキルの一覧を読み込めませんでした: <理由>」) | 失敗を忘れる。次の問い合わせで取り直す |
| 実行も覚えた一覧も無い | 空の一覧。`loading` は真 | 会話の `cwd` で、一覧だけを取る呼び出しを始める。同じ組からの問い合わせは、進行中の取得結果を共有する。取れたら、その会話と、その組の一覧として覚える |

- `init` を受ける前の実行では `commands()` を呼ばない。SDK の `supportedCommands()` は起動を待つので、応答待ちの 10 秒を超えることがあるためである
- 実行が `init` を受けたら、ランナーはその実行の `commands()` を呼ぶ。結果をその会話とその組の一覧として保存し、同じ組のほかの会話の一覧は消す。問い合わせに応じて実行から一覧を取得したときも同じように扱う
- 覚えた一覧はランナーのメモリに置き、ランナーの再起動で消える。実行の無い会話には覚えた一覧を返し、取り直さない。スキルを足したプロジェクトの会話で実行が `init` を受けると、同じ組の会話でも新しい一覧を使う
- 一覧には、Agent SDK が返すもの (プロジェクトとユーザーのスキル、プラグインのスキル、Claude Code の組み込みのコマンド) をすべて入れ、並べ替えない。内部用のコマンドを候補から外すことと、絞り方と並びは画面が決める (`features/conversation.md`「スキルの一覧」)
- 名前は Agent SDK のまま、先頭の `/` を含めない。画面のサーバーも足さずに渡す

#### アプリのツールの受け渡し

ランナーの各モジュールは、AI に渡すツールを `AppToolRegistry` に登録する。ツールの中身と会話の種類ごとの渡し方は `features/conversation.md`「AI に渡すツール」が持つ。

```ts
type AppToolContent = { type: "text"; text: string } | { type: "image"; mediaType: string; data: Buffer };
type AppTool = {
  name: string; // Claude Code では mcp__mantra__<name>。Codex の名前は features/agent.md「アプリのツール」に従う
  description: string;
  input: ZodRawShape;
  alwaysLoad: boolean;
  autoAllow?: boolean; // 真なら、実物は mcp__mantra__<name> を options.allowedTools に入れ、許可の確認を出さずに使わせる
  handler(input: unknown, ctx: { conversationId: string; projectId: string }): Promise<{ text: string; isError: boolean; content?: AppToolContent[] }>;
};
```

Claude Code の実物は、会話ごとに `createSdkMcpServer({ name: "mantra", tools })` で MCP サーバーを作り、`options.mcpServers` に渡す。
ツールの処理は、渡された会話を使う。入力の最上位に余分なキーを付けた呼び出しは `z.strictObject` で断る (DESIGN.md「既知の制約」)。

計画ツールは、会話の種類を問わず登録する。各エージェントの実装はツールを渡し、実行と結果を同じ呼び出し ID で記録する。順序が逆でも、タイムラインは保存した両方から計画を求める。

アプリのツールの処理は、質問の回答を待つために長く返らないことがある (`ask_developer`)。`ask_developer` の処理は、会話の実行の `question()` と同じ手順で `question` の記録と `questions` の行を書き、回答が届くか、割り込みか停止で保留が解けると戻る。戻りの文は、答えを 1 問ずつ `Q: <質問の文>` と `A: <答えの文字列>` にした文とする。回答に画像が添えられていれば、その質問の答えの文の直後に画像の内容ブロックを置く (`features/question-answer.md`「AI への渡し方」)。

アプリのツールの戻りには、`content` に文字と画像の内容ブロックを順に並べられる。`content` があるときは、アダプターは `text` の代わりにその内容ブロックをツールの結果に並べる。`ask_developer` 以外のツールは `content` を返さず、文字だけの戻りのままとする。`ask_developer` の結果に含まれる画像は `tool_result` の記録に保存せず、`omitted_images` にも数えない。同じ画像の識別子を回答の記録が持つためである。

Codex の `item/tool/call` は、登録したツールの入力の検査を `z.strictObject` で先に行わず、`ask_developer` の処理に渡して、`ask_developer` の検査と直し方の文を使う。

#### 偽物 (`ScriptedAgent`)

テストと E2E は、台本どおりに `AgentOutput` を流す偽物を使う。

- ランナーは、環境変数 `MANTRA_AGENT=fake` のときに偽物を使い、`MANTRA_AGENT_SCRIPT` の台本のファイルを読む (「環境変数」)
- 台本は JSON で、`e2e/agent-scripts/` と各テストの近くに置く。形は `src/shared/agent-script.ts` の Zod のスキーマが正本である
- アプリのツールの呼び出しは、登録した処理を実際に通す。ツールの呼び出しが記録と画面に届く流れを、結合のテストと E2E で確かめるためである
- 偽物は、実行を開いたときと、2 番目からの番 (指示で始める番と `after_background` の番) の始めに `init` を流す。Agent SDK が番ごとに `init` を流すのを写すためである (DESIGN.md「既知の制約」)
- 偽物は、受けた `OpenParams` を順に覚える

```json
{
  "rules": [
    {
      "match": "^/dev-spec",
      "after_background": [{ "text": "テストが終わりました。" }, { "end": "success" }],
      "steps": [
        { "text": "設計を始めます。" },
        { "tool": "Edit", "input": { "file_path": "src/a.ts" }, "result": "ok", "diff": { "path": "src/a.ts", "change": "edit", "hunks": [] } },
        { "shell": "git add -A && git commit -m 'design'" },
        { "ask": [{ "question": "どちらにしますか?", "header": "方針", "options": [{ "label": "A", "description": "" }], "multi_select": false }] },
        { "hold": true },
        { "background": "t1" },
        { "rate_limit": { "status": "rejected", "resetsAt": 1764000000 } },
        { "end": "success" }
      ]
    }
  ],
  "fallback": [{ "text": "了解しました。" }, { "end": "success" }],
  "completions": [{ "purpose": "title", "match": "", "text": "認証の修正" }],
  "commands": [{ "name": "dev-spec", "description": "設計ループ。..." }]
}
```

| 段 | 動き |
| --- | --- |
| `text` | `message_start`、`text_delta` を 1 件、`message_usage`、`assistant_text` の順に流す。`message_usage` の値は、段に `usage` (数) があればその値、無ければ文字数 ÷ 4 の切り上げとする |
| `tool` | `tool_use` と `tool_result` を流す。`diff` があれば結果に付ける。`images` (`{ "media_type", "data" }` の配列。`data` は base64) があれば、結果に画像として付ける。名前が `mcp__mantra__` で始まるツールは、`AppToolRegistry` に登録した処理を実際に呼び、その戻り値を結果にする。台本の `result` は使わない |
| `shell` | 会話の `cwd` でコマンドを実際に実行し、`Bash` の `tool_use` と、標準出力と標準エラーをつないだ `tool_result` を流す。終了コードが 0 でなければ `is_error` を真にする |
| `ask` | `onQuestion` を呼び、回答が返るまで次へ進まない。断られたら、断りの文を覚えて次の段へ進む。実物のアダプタが、断りを AI に返して番を続けるのと同じである |
| `permission` | `onPermission` を呼び、答えが返るまで次へ進まない |
| `hold` | 停止の操作が来るまで次へ進まない。止まると `turn_end` (`error_during_execution`) を流す。セッションでは `releaseCompletion` でも解放される (下の箇条書き) |
| `rate_limit` | `rate_limit` を流す。続けて `end` を書くと、その番が終わる |
| `end` | `turn_end` を流す。値は `subtype` に入る。API の失敗を表すときは `terminal_reason: "api_error"` を添える |
| `background` | 偽物の持つ集合にタスクを足し、`background_task` (`running: true`) と、集合の全体の `background_tasks` を流す。値はタスクの ID で、`{ "background": "t1", "ambient": true, "type": "monitor" }` のように `ambient` と `type` (`task_type`) を添えられる (無ければ偽と `local_bash`)。`tool_use_id` を書くと `background_task` にその値を入れ、`description` は集合の記述に使う。コマンドの出力は `output` に書くと `taskOutput` が返す。サブエージェントの `steps` の中の `background` の段は、そのサブエージェントのタスクを親 (`parentTaskId`) にする |
| `subagent` | サブエージェントの 1 回を流す。形は下の箇条書きにある |

ステータスラインの値 (`features/status-line.md`) を確かめるために、台本は次の項目も持てる。どれも省ける。

| 台本の項目 | 動き |
| --- | --- |
| 最上位の `session` (`{ "model": "claude-opus-5-5", "modelDisplayName": "Opus 5.5", "thinking": true, "fast": false }`) | `init` にこの値を載せる。無ければ `model` は `"fake"`、ほかは null と偽にする |
| `end` の段に添える `values` (例: `{ "end": "success", "values": { "apiDurationMs": 397000, "contextTokens": 152000, "contextWindow": 1000000, "effort": "high" } }`) | `turn_end` の前に `context_usage` と `effort` を流し、`turn_end` の `apiDurationMs`・`contextWindows` にこの値を入れる。無ければ `context_usage` と `effort` を流さず、`turn_end` の値は 0 と空にする |
| `rate_limit` の段の `rateLimitType` と `utilization` | `rate_limit` の同じ項目に入れる |
| 最上位の `usage_windows` (月枠の例は `{ "available": true, "fiveHour": null, "sevenDay": null, "monthly": { "percent": 27.5, "resetsAt": 1797327000000 } }` か `"fail"`) | `usageWindows()` の答えにする。`"fail"` なら失敗を返す。無ければ `available: false` を返す |

`subagent` の段は `{ "subagent": { "task": "a1", "description": "説明", "prompt": "依頼の文", "via": "Agent", "steps": [...], "end": { "status": "completed", "summary": "報告の文" } } }` の形にする。

- `via` が `Agent` なら、親の `tool_use` (名前 `Agent`、`input` に `description` と `prompt`) を流す。`SendMessage` なら、親の `tool_use` (名前 `SendMessage`、`input` に `to` と `message`) を流す。親の `tool_use` の `parentToolUseId` は、この段を流している文脈のもの (会話の AI なら `null`) にする
- 続けて `subagent_started` を流す。`toolUseId` は親の `tool_use` の ID、`taskId` は `task` の値にする
- `steps` の `text`・`tool`・`subagent` の段を、`parentToolUseId` をこのサブエージェントの起動の `tool_use` の ID にして流す。`via` が `SendMessage` の回では、同じ `task` の最初の回の `Agent` の `tool_use` の ID を使う。`steps` の中の `subagent` の段は、サブエージェントの中の起動になる
- `end` があれば、`subagent_ended` と、親の `tool_use` の `tool_result` (本文は `summary`) を流す。`end` が無ければ、そのサブエージェントは動作中のまま残り、テストは偽物の `finishSubagent(task, end)` で終わらせる
- `"background": true` を添えた段は、`background` の段と同じに、`task` の値を ID にして集合へ足し、終わりで外す。種類は `local_agent` にし、裏で動くサブエージェントの中の段なら、そのタスクを親にする。裏で動くサブエージェントで、タスクの数と会話の状態を本物と同じに動かすためである。`subagent_started` の `background` には、この値 (無ければ偽) を流す
- `end` に `"notify": false` を添えると、`subagent_ended` を流さず、起動の `tool_result` だけを流す。前景で終わりの知らせが来ない回を作るためである
- `end` の無い前景の段を流しているあいだに停止の操作が来たら、起動の `tool_result` を `is_error: true` で流してから番を終える
- `runId` は、段ごとに `<task>-<回の番号>` を流す

- 指示を受けるたびに、本文が `match` の正規表現に合う最初の規則の `steps` を流す。合う規則が無ければ `fallback` を流す
- テストは偽物の `progressBackground(taskId)` を呼んで、そのタスクの `task_activity` を流す。サブエージェントが進み具合の知らせを出したときの代わりで、時計を進めたテストで活動が戻ることを確かめるためである
- 偽物の `stopBackgroundTask(taskId)` は、そのタスクを集合から外し、`background_task` (`running: false`) と `background_tasks` を流す。タスクが `local_bash` なら `subagent_ended` (`status: "stopped"`) も流す。番は止めず、始めもしない (実物の SDK と同じ。ランナーが送る止めたことを伝える文が `match` に当たる規則で番が始まる)。`after_background` は流さない。`taskOutput(taskId)` は、台本の `background` の段の `output` を返す
- テストは偽物の `finishBackground(taskId, status)` を呼んで、バックグラウンドのタスクを終わらせる。`status` は `completed` (既定)・`failed`・`stopped` のどれかである。偽物は、いま開いている実行の集合からタスクを外して `background_task` (`running: false`) と `background_tasks` を流す。タスクが `local_bash` なら `subagent_ended` (`status` 付き) も流し、ランナーが `background_command_ended` を書くようにする。続けて、そのタスクの `background` の段を流した規則の `after_background` の段を、指示を受けずに流す。SDK がタスクの終わりで始める番の代わりである。`after_background` が無い規則では、終わりの出力だけを流す
- 番が動いているあいだにタスクを終わらせたときは、`after_background` をその番の `turn_end` のあとに流す。その番を停止の操作で止めたときと、実行を閉じたときは流さない。SDK は番の途中に次の番を始めず、止めた会話と閉じた実行ではタスクの終わりで番を始めないためである
- 偽物の `stopBackgroundTasks` と停止は、集合にタスクがあれば、すべて外して `background_task` (`running: false`) と空の `background_tasks` を流す。`after_background` は流さない。止めたタスクの ID を覚え、テストから読める
- `after_background` には、`text`・`tool`・`shell` のどれかの段を入れる。ランナーは、指示を送っていない会話の番の始まりを `message_start`・`assistant_text`・`tool_use` で知る (本書「バックグラウンドのタスクの数」)。`end` だけの段では番の始まりが届かず、終わったタスクが 60 秒まで数に残る
- `after_background` の `ask` と `permission` の段は、`text`・`tool`・`shell` の段の後に置く。ランナーは、番の始まりを読むまで質問と許可の確認を待たせるので、前に無いと待ちが解けない (本書「質問と許可の確認を受け付ける番」)
- 停止の操作で `ask` か `permission` の段の保留が解けたときは、次の段へ進まずに `turn_end` (`error_during_execution`) を流す。ほかの段と同じく、停止は段の切れ目で見る
- 停止の操作を受けたときに、番の段を流し終えていて `end` の段が無かったときも、`turn_end` (`error_during_execution`) を流す。ランナーは止めた番の `turn_end` を待つので、流さないと止める操作が返らない
- `after_background` に `ask` か `permission` の段を置くテストは、前の番の `turn_end` が記録されてから `finishBackground` を呼ぶ。番が動いているあいだに終わらせると、`after_background` は前の番の `turn_end` の直後に流れる。そのため、ランナーが前の番の `turn_end` を読む前にコールバックが届き、前の番の質問として受け付けることがある
- 偽物は、番が動いているあいだに指示を受けたら、その指示に当たる規則の段を、いまの番の `end` の段の前に差し込んで同じ番で流す。差し込む段の `end` は流さない。いまの番に `end` の段が無ければ末尾に足す。SDK が始めた番の途中で届けた指示が、その番に入るのを写すためである (本書「番の始まりの番号」)。テストは、`after_background` の `shell` の段に登録した処理で番を止めておき、そのあいだに指示を送る
- 1 回きりの呼び出しには、`purpose` が同じで、`prompt` が `match` に合う最初の `completions` の `text` を返す。合うものが無ければ空の文字を返す。`text` の中身の形は、呼び出す機能が決める
- `completions` に `usage` (`input`、`output`、`cacheCreation`、`cacheRead`) と `model` があれば、`Completion` にその値を入れる。省略時はトークン数を 0、モデルを null にする
- `completions` に `finishReason` (`stop` か `length`) があれば、`Completion.finishReason` に入れる。省略時は `stop` にする
- `completions` に `hold: true` を付けると、その 1 回きりの呼び出しは、テストが偽物の `releaseCompletion` を呼ぶまで返らない。`releaseCompletion(match?)` は、同じ `match` の項目を使った止まっている呼び出しを 1 つ解放する。`match` を省くと、止まっている呼び出しをすべて解放する。並列に動く呼び出しの数を確かめるためである
- セッション (`readOnlyTools` を付けて開いた実行) の `hold` の段は、停止の操作か実行を閉じるまで次へ進まない。テストが偽物の `releaseCompletion(match?)` を呼ぶと解放され、次の段へ進む。`releaseCompletion` は、1 回きりの呼び出しの `completions` の保留と、セッションの `hold` の段の保留の両方を解放する。`match` を省くと全部を、渡すと、その `match` の正規表現に当たる規則の `hold` の段の保留を解放する。1 回きりの呼び出しの `completions` では、項目の `match` の文字列と同じものを渡す。会話の `hold` の段は停止の操作だけが解放し、止まると `turn_end` (`error_during_execution`) を流す。セッションの `hold` の段は、返信の途中の状態を作るためにテストから解放でき、解放されたときは断らずに次の段へ進む (別の動きである)
- 台本の最上位に `session_resume` を置ける。`"fail"` なら `resume: true` で開いた実行の `initialized()` が「セッションを再開できませんでした。」で失敗を返す。`{ "model": "<モデル名>" }` なら、`resume: true` で開いたときの `init` の `model` をその値にする (デフォルト接続でモデルが変わったときの代わり)。無ければ、再開しても同じ `init` の値を返す
- セッションで読み取りと検索のツールを呼ぶ回は、`tool` の段の名前を `Read`・`Grep`・`Glob` にして流す。偽物はファイルを実際に読まず、段の `result` の値をそのまま返す
- `subagent` の段で、発言の ID の列と、子の履歴を読むたびに返す応答の列を指定できる。履歴の偽物は `SubagentHistory` を実装する。空の履歴、一部だけの履歴、同じ ID を含む履歴、読み出しの失敗を順に返せるようにする。Codex の子では `end` の `tokens` にスレッドの最後の累計とモデルを指定する
- `commands` は、一覧だけを取る呼び出しと、開いた実行の `commands()` の両方が返す一覧である。無ければ空の一覧を返す。名前は実物と同じく先頭の `/` を含めない
- 時間を待つ段は持たない。作業中の状態は `hold` で作り、実時間を待たずにテストを進める
- `shell` は、偽物の AI に git の操作 (コミット、push、merge) やコマンドの実行をさせるためにある。E2E では `/bin/sh -c` で実行する。ユニットテストでは、テストが登録した処理が動く (「外界を使うテスト」)
- `fork` は新しい UUID を返し、元の会話の規則をそのまま使う。再開は同じ台本の続きを使う
- `uuid` を付けた指示を受けて番を始めるときは、段を流す前に、その `uuid` の `prompt_started` を流す。Codex では、指示の `uuid` とは別に番の ID を生成し、`turnId` に入れる
- `resumeAt` を受けて開いたときは、`init` の直後に空の `turn_end` (`success`) を流す。実物が作り直しの直後に出す空の `result` の代わりである
- 台本の最上位の `resume_drops_turn` が `"refuse"` なら、`resumeAt` を受けて開いた実行の `initialized()` は、`Resume rejected by --resume-drops-turn:` で始まる文で失敗を返す。このときは空の `turn_end` を流さない。SDK が作り直しを断ったときの扱いを確かめるためである
- 時計とタイマーは `Clock` の Port で受け、テストでは進められる偽物を渡す

#### `gh` の偽物

両方のプロセスは、`gh` の実行を共有の実行器 `GhRunner` で行う。各機能の GitHub の Port の実物 (`gh-cli.ts`) は、この実行器を使う。テストと E2E は、実行器を台本どおりに答える偽物に差し替え、本物の GitHub を呼ばない。

```ts
interface GhRunner {
  run(args: string[], opts: { cwd: string; stdin?: string; signal?: AbortSignal }): Promise<{ stdout: string; stderr: string; exitCode: number }>;
}
```

```json
{
  "responses": [
    { "match": "^pr view ", "stdout": "{\"state\":\"OPEN\"}", "exit_code": 0 },
    { "match": "^pr list ", "stdout": "[]", "exit_code": 0 }
  ],
  "fallback": { "stdout": "", "stderr": "no response in script", "exit_code": 1 }
}
```

- 両方のプロセスは、`MANTRA_GH` があると、そのファイルを台本として読む。形は `src/shared/gh-script.ts` の Zod のスキーマが正本である
- 偽物は、呼ばれるたびに台本のファイルを読み直す。E2E は途中で台本を書き換えて、PR の状態を open から merged に替える
- 引数を空白 1 つでつないだ文字列が `match` の正規表現に合う、最初の応答を返す。合うものが無ければ `fallback` を返す
- 偽物は受けた引数と `stdin` を順に覚え、テストが投稿の中身を確かめられるようにする
- 台本の中身 (どの `gh` の呼び出しに何を返すか) は、`gh` を呼ぶ機能が決める

#### 外界を使うテスト

ユニットテスト (`CI=1 vp test --run`) は、外界を偽物に差し替えて流す。外界とは、テストのプロセスの外で動くコマンドと擬似端末、OS のプロセスとシグナル、実時間の待ちである。一時ディレクトリのファイル、本物の SQLite、テストのプロセスの中で開くソケット・HTTP のサーバー・Worker は外界に数えず、そのまま使う。E2E は外界の実物を使う。

決定: 外界の実物を使ってよいのは、次の 3 つの場合だけにする
1. アダプタのテストで、本番のコードが外界を呼ぶ形のうち E2E が通らないものを、1 件ずつ確かめる
2. 確かめる振る舞いそのものがプロセスをまたぐ (2 つのプロセスの SQLite のロック、プロセスの再起動、開発用のコマンドの起動、シェルの中のプロセスをシグナルで止めること)
3. アプリが頼りにしている外界の振る舞いを、偽物では確かめられない (例: rg が .gitignore を読むこと)。確かめる項目を表に挙げたものに限る

理由: テストで確かめるのは、アプリが外界に何を頼み、返った結果をどう扱うかである。外界の挙動は外界自身が保証する。外界の実物は起動が遅く、実時間で待つテストは負荷で落ちる
採らなかった案: git だけを偽物にする (rg・端末・シェル・タイマーの実物が残り、同じ理由で遅く、落ちやすいままになる)

決定: 外界の実物を使うテストは、下の表の「実物で残すテスト」と「別のプロセスを使ってよいテスト」に挙げたものだけにする
理由: 表に無い起動を、子プロセスの起動の記録で機械的に見つけられるようにするため

外界ごとの扱いは次のとおりである。

| 外界 | ユニットテストでの扱い | 実物で残すテスト |
| --- | --- | --- |
| git | 下の「git の偽物」 | 「git の偽物」の「本物の git で確かめる呼び出し」の表 |
| Codex の app-server | Codex の実物は、プロセスの起動の口を受け取る。ユニットテストは、台本どおりに知らせと要求を流す偽物の JSON-RPC の相手を渡す (`features/agent.md`「テスト方針」) | なし。本物の Codex CLI はログインが要るので、テストから呼ばない。`@openai/codex` の版を上げるときは、手元の Codex CLI で `features/agent.md` の受け入れ基準をなぞって確かめる |
| Ollama Cloud | モデル一覧の応答と SDK の子プロセスの起動をテストで差し替える。API キーにはテスト用の値を使う | なし。実際のサービスをテストから呼ばない |
| Fireworks | Nexus のプランの利用量の応答と SDK の子プロセスの起動をテストで差し替える。API キーにはテスト用の値を使う | なし。実際のサービスをテストから呼ばない |
| 偽物の AI の台本の `shell` の段 (`/bin/sh -c`) | `ScriptedAgent` がコマンドの実行の口を受け取る。既定は `/bin/sh -c` で、E2E はこれを使う。ユニットテストは、コマンドの文字列ごとに処理を登録した口を渡し、登録の無いコマンドは失敗にする。`pwd` は作業ディレクトリを返す処理に、合図のファイルを待つループはテストが解く Promise を待つ処理に、git の操作は git の偽物を変える処理に替える。台本の形は変えない | `src/runner/modules/conversation/adapter/scripted-agent.test.ts` の 1 件 (shell の段がコマンドを実際に実行し、出力と終了コードを写す) |
| rg (ファイルの検索) | ファイルの API を通すテスト (`src/server/modules/workspace/adapter/http.test.ts`) は、検索の Port (`SearchPort` の `files` と `content`) の偽物を渡す。偽物は、テストが決めたパスの一覧と一致の行を返す | アプリが頼りにする rg の振る舞い 4 つを、`src/server/modules/workspace/adapter/http.test.ts` から `src/server/modules/workspace/adapter/rg.test.ts` へ移し、本物の rg で 1 件ずつ確かめる (決定の 3)。4 つは、.gitignore に書いたファイルを除くこと、`-e` で渡した `--pre` のような語を語として扱うこと、壊れた正規表現で rg のエラーの 1 行目を返すこと、`RIPGREP_CONFIG_PATH` の設定を読まないことである |
| open コマンド (ファイルツリーの x で、サーバーの Mac のアプリで開く) | ファイルの API を通すテストは、開く口 (`SystemOpenPort`) の偽物を渡す。偽物は渡された絶対パスを記録し、テストが決めた結果を返す。画面のテストは fetch を偽物にする。E2E でも x を押さない (`features/files.md`「テスト方針」) | `src/server/modules/workspace/adapter/system-open.test.ts` で、実物の口が起動するコマンドを `open` から害の無い実行ファイル (`/bin/echo` や、決まった終了コードで終わる一時ディレクトリのスクリプト) に差し替え、3 つを 1 件ずつ確かめる (決定の 1)。3 つは、空白や `$` を含むパスをシェルを通さず 1 つの引数で渡すこと、終了コードが 0 でないときに標準エラーの 1 行目を文に入れること、コマンドが無いときの文である。10 秒の時間切れは、偽物の時計で起こす。本物の `open` は起動しない。開発者の Mac でアプリや Finder が開くためである |
| 擬似端末 (`node-pty`) と、シェルの中のジョブを止める `ps` とシグナル | シェルの中のプロセスを止めることを確かめないターミナルのテスト (上限、オリジン、404、入力の大きさ、同じ場所の共有、`snapshot`、開き直し) は、`createPtySessions` の `spawn` に偽物の擬似端末を渡し、ジョブを止める処理 (`stopTerminalJobs`) にも偽物を渡す。偽物の擬似端末は入力を記録し、テストが出力と終了を流す。`terminal-jobs.ts` は変えない。このファイルは監視役のプロセスに文字列で読み込まれ、Node の組み込みだけを import できるためである | シェルの中のプロセスを止めることを確かめるテスト (worktree の削除や片付けでシェルとジョブが終わる、止められないときの結果) は、本物の擬似端末と `ps` を使う (決定の 2)。worktree のパスと環境でシェルが開き、`pwd` の出力が届くことも、本物の擬似端末で 1 件だけ確かめる。E2E は出力が出ることまでを見て、作業ディレクトリの値は見ないためである。これらのテストは `src/server/modules/workspace/adapter/terminal-process.test.ts` (新しく作る) に集め、`terminal.test.ts` には偽物の擬似端末のテストだけを残す。`src/server/terminal-hmr.test.ts` も本物を使う |
| zsh の補完 (補完のプロセス) | 補完のプロセスは、プロセスの起動と入出力の口、時計を受け取る。ユニットテストは、台本どおりに候補と完了の合図を返す偽物のプロセスの口 (偽物の擬似端末) を渡し、期限は偽物の時計で起こす (`src/server/modules/workspace/adapter/shell-completion-worker.test.ts`) | 本物の zsh の補完が返す候補 (`git p` のサブコマンドなど) と、起動ファイルに書いた `zstyle` の `user-commands` を読むことを、`src/server/modules/workspace/adapter/shell-completion-zsh.test.ts` で確かめる (決定の 3)。zsh が無い環境では飛ばす |
| タイムラインの定期レポートと催促 | ランナーに偽物の時計とエージェントを渡す。報告の期限を進め、番の開始・ツール終了・停止の順を制御する | なし |
| テストのコードが起動するコマンド (`/bin/pwd`、`mkdir`) | Node の関数 (`realpathSync`、`mkdirSync`) に替える | なし |
| Mac に入った Anthy の辞書 (`anthy.dic`) | ユニットテストでは読まない。辞書を探す処理は環境変数と候補のパスの一覧を受け取り、テストは一時ディレクトリに置いたファイルを渡す。画面のテストは、Anthy を Port の偽物に差し替える (`features/prompt-ime.md`「テスト方針」) | なし (E2E が本物の辞書とビルドした WASM で、変換と学習を通す) |
| SQLite の書き込みのロック (別の接続が書き込み中で、書き込みが待たされるか `SQLITE_BUSY` で失敗する) | 書き込みの失敗の扱いを確かめるテストは、本物のロックで実時間を待たない。別のスレッドでロックを持たせることもしない。`src/test/sqlite-busy.ts` で、渡した接続の書き込みの文を `SQLITE_BUSY` の `SqliteError` で失敗させ、外したら元に戻す。失敗を投げた後に呼ばれる口で、呼び出しの期限などの次の出来事を偽物の時計で起こす。失敗するのは渡した接続だけで、その接続の `exec` は SQL を問わず失敗し、書き込む PRAGMA も失敗する (本物のロックでは `wal_checkpoint` は失敗せずに `busy=1` を返す)。データベースそのもの (一時ディレクトリの本物の SQLite) は、そのまま使う | 本物のロックを使ってよいのは、次の 2 つの形と、下の「別のプロセスを使ってよいテスト」の表に挙げたものに限る。1 つは、実時間を待たない形で、同じスレッドの別の接続で `BEGIN IMMEDIATE` を取り、待たされる接続の `busy_timeout` を 0 にしてすぐ失敗させる形で、`src/server/modules/workspace/adapter/project-routes.test.ts`、`src/server/modules/recap/adapter/http.test.ts`、`src/server/modules/stock/adapter/settle-send.test.ts` (本番のコードが `busy_timeout` を切り替えることを確かめる) がこれに当たる。もう 1 つは、短い実時間を待って、書き込みがロックを待っている最中であることそのものを確かめる `src/server/modules/stock/adapter/http.test.ts` の 1 か所 (待たされる接続の `busy_timeout` を 25 ms にし、待っている最中を 150 ms の実時間で確かめる) である |
| 別のプロセス | 上の決定の 2 に当たるテストだけが使う。SQLite の書き込みのロックを持ち続けるだけの相手は、別のプロセスではなく Worker (`node:worker_threads`) で作る (`src/server/modules/stock/adapter/http.test.ts` と同じ作り) | 下の一覧 |

別のプロセスを使ってよいテストは次のとおりである。どれも、プロセスをまたぐことが確かめる振る舞いの一部である。

| テストのファイル | 別のプロセスで作るもの |
| --- | --- |
| `src/shared/db/startup.test.ts`、`src/runner/backup-startup.integration.test.ts`、`src/shared/workspace/sqlite-worktree-activity.test.ts` | 2 つのプロセスが同じデータベースやファイルを同時に扱う場面 |
| `src/server/restart-update.test.ts`、`src/server/runtime-process.test.ts`、`src/server/runtime.test.ts`、`src/server/terminal-hmr.test.ts`、`src/runner/app.test.ts`、`src/runner/modules/conversation/adapter/child-processes.test.ts`、`src/runner/modules/conversation/adapter/ipc-socket.test.ts` | 起動・再起動・終了するプロセスと、そのソケット |
| `scripts/prod.test.ts` | `vp run prod` の `scripts/prod.mjs` と、偽物の画面のサーバー・ランナー・復元の処理。確かめる振る舞いが、子プロセスの起動・停止・起動し直しだからである |
| `scripts/lefthook.test.ts` | `lefthook.yml` の pre-push の各コマンドを実行するシェル。作業ツリーの `vp` が選ばれ、どのコマンドにも Git の標準入力が渡らないことを確かめる。`vp` と `deno` には一時ディレクトリの偽物を使う |
| `src/runner/dev.test.ts`、`src/server/dev-startup.test.ts` | 開発用のコマンド。`dev.test.ts` は、`vp run dev:runner` が動かす `node src/runner/dev.mjs` を `vp` を通さずに直接起動する (DESIGN.md「既知の制約」の `vp` の同時起動)。`dev-startup.test.ts` は `vp dev` を起動する。確かめる振る舞いが `vp dev` の起動そのものだからである |
| `src/server/modules/conversation/adapter/http.test.ts` の待ち行列の競合のテスト | 指示を届ける途中に割り込む、別の接続の編集。テストのプロセスは `curl` の同期の呼び出しで止まるので、編集を受けるサーバーは別のプロセスに置く。サーバーはテストのファイルで 1 つだけ起動し、データベースのパスと HOME のディレクトリを要求ごとに渡す。テストのケースごとにサーバーを起動し直さない。要求を送る `curl` も、この表の起動に含める |
| `src/shared/command.test.ts` | コマンドと、そのコマンドが起動した子プロセスと孫プロセス。確かめる振る舞いが、中断したときにプロセスの木が止まることだからである |

- ユニットテストが外界の実物を使っていないかは、子プロセスの起動を記録する仕組みを付けてテスト全体を流して確かめる。たとえば、`node:child_process` の起動の関数を包み、テストのファイルの名前と起動したコマンドを書き出す。この表と各節の「実物で残すテスト」に無い起動が出たら、偽物に替えるか、表に足す
- 上の表のテストが別のプロセスとして起動した画面のサーバーやランナーは、その中でさらにコマンドを起動する (ビルドの ID の `git rev-parse`、`tailscale`、`ps`、偽物の AI の `shell` の段)。これらは、そのプロセスを起動したテストのファイルの起動として数える
- 擬似端末は `node:child_process` を通らないので、子プロセスの起動の記録には出ない。`terminal.test.ts` では、`createPtySessions` を呼ぶすべての箇所が `spawn` に偽物を渡し、`node-pty` の値を import しない (`import type` はよい)
- 本番のコードに外界の呼び出しを足したら、E2E が通るかを見る。通らなければ、実物で残すテストを 1 件足す

#### git の偽物

git は、外界の中でテストが最も多く起動するもの (1 回の実行で約 13,700 回) で、テスト全体の時間の大半を占める。決まりは「外界を使うテスト」のとおりで、この節は git の偽物の形を決める。

決定: 確かめる層ごとに、Port の偽物と実行器の偽物の 2 つを使い分ける
理由: ルートや結合のテストは、ブランチや worktree の状態の移り変わりを確かめたい。アダプタのテストは、git の引数と出力の文字列を確かめたい
採らなかった案: テストのリポジトリを使い回して起動の回数を減らす (テストどうしが状態を共有し、順序で結果が変わる)。結合のテストも git の実行器の層で差し替える (git の出力の文字列で状態を真似ることになり、テストが壊れやすい)

偽物は、テストが確かめる層に合わせて 2 つ使う。

| 確かめる層 | 差し替えるもの | 偽物 |
| --- | --- | --- |
| ルート・ユースケース・結合のテスト | `domain` の git の Port (`WorktreeGitPort`、`ProjectGit`、`LifecycleDependencies` の `git`、改善案の Git の Port `ImprovementGit` (`features/improvements.md`「実装の配置」)) | Port の偽物 (`src/test/fake-git.ts`)。状態をメモリに持つ |
| アダプタのテスト (git の引数の組み立てと出力の読み取り) | git の実行器 `GitRunner` | 実行器の偽物 (`src/test/scripted-git.ts`)。git の出力の文字列を台本で返す |

**Port の偽物**: 1 つのテストの中で、画面のサーバーとランナーの Port の偽物は 1 つの状態を共有する。片方が作った worktree やコミットを、もう片方が読むためである。

- 状態に持つもの: リポジトリのパスごとの既定ブランチ、ブランチとその先頭のコミット、コミット (親、メッセージ、時刻、変えたファイルとその中身)、worktree (パス、ブランチか detached、未コミットのファイル、未 push のコミット)、リモートのブランチ、リモートがあるか
- worktree は上流のブランチを持たない。残っているものの確認は、上流の無い状態として答える。上流があるときの未 push の数え方 (`rev-list --count @{u}..HEAD`) は、本物の git で確かめる (下の「本物の git で確かめる呼び出し」の表の、共有の `git-cli.ts` の行)
- worktree を作ると、偽物はそのパスにディレクトリを作る。消すと、そのディレクトリを消す。ターミナルとファイルの API は、本物のディレクトリを読むためである
- 状態から決まらない結果は、テストが台本で渡す。例: merge したときに衝突するか、衝突した中身、push と fetch の失敗、`ls-remote` の答え
- テストは、Port のメソッドごとに、呼ばれる前と後に動く処理を登録できる。Port の呼び出しのあいだに worktree が動かされたり消されたりする競合を、この処理で作る
- 偽物は、受けた呼び出しを順に覚える。テストは、アプリが何を頼んだかをこの記録で確かめる
- 台本に無い呼び出しを受けたら、偽物は例外を投げてテストを落とす。黙って成功を返すと、頼んでいない操作に気づけないためである

**実行器の偽物**: アダプタのテストは、git の出力の文字列を台本で渡し、アダプタが組み立てた引数と、出力を読んだ結果を確かめる。git の出力の見本は、本物の git が出す形をそのまま書く。

- 台本の応答は、引数の正規表現と出力の組である。合う応答を上から順に 1 回ずつ使う。同じ引数の 2 回目に別の出力を返すためである (例: worktree の一覧を 2 回読み、あいだで worktree が動いた場合)
- 応答には、返す前と後に動く処理を添えられる。アダプタの中の git の呼び出しのあいだで worktree を差し替える競合を、この処理で作る
- 台本に合う応答が無ければ、例外を投げてテストを落とす
- 受けた引数・作業ディレクトリ・標準入力を順に覚える

決定: 実行器の偽物は `ScriptedGh` を使わずに作る
理由: `ScriptedGh` は合った応答を何度でも返し、合わなければ `fallback` を返す。順番に違う出力を返す場面と、台本に無い呼び出しで落とす決まりを表せない。`ScriptedGh` は E2E と共有する `gh` の台本の形に縛られている

**git を直接起動している処理と、`GitRunner` を直接受け取る部品**: 次のとおりに扱う。本番のコードの変更は、差し替えの口と、git の操作を Port のメソッドへ移すことに限る。

| 処理 | 扱い |
| --- | --- |
| ファイルの検索が、シンボリックリンクを探す `ls-files` と `check-ignore` (`src/server/modules/workspace/adapter/rg.ts`) | `GitRunner` を受け取る。既定は本物 |
| worktree の削除の記録 (`src/server/modules/workspace/adapter/worktree-removal-storage.ts`) | `rev-parse --git-common-dir` を `WorktreeGitPort` のメソッドに移す。理由は上と同じである |
| 組み立ての部品 (`src/server/modules/workspace/adapter/project-dependencies.ts`) | `GitRunner` の代わりに Port を受け取れるようにする。既定は本物の Port |

画面のサーバーとランナーの組み立て (`createApp` とランナーの `startRunnerApp`、各 `*-dependencies.ts`) も、git の Port を外から受け取れるようにする。既定は本物である。

**本物の git で確かめる呼び出し**: 本番のコードが呼び、E2E が通らない git の呼び出しは、その呼び出しを持つアダプタのテストに、本物の git で 1 件ずつ残す。git の版が変わって引数や出力の形が変わったことに気づくためである。E2E が通る呼び出しは、E2E が本物の git で確かめるので、ユニットテストに残さない。

- E2E が通るかは、git を記録するラッパーを、`e2e/start-server.sh` が起動する画面のサーバーとランナーの `PATH` の先頭にだけ置いて `vp run e2e` を流し、記録に出たサブコマンドと引数の形で決める。E2E のテスト自身が前提を作るために起動する git は記録しない。本番のコードの git の呼び出しのうち、記録に出ないものが対象である
- E2E が成功の経路だけを通る処理の失敗の経路は、記録では決めずに、表に手で入れる。呼び出しは記録に出るが、失敗の扱いは E2E で確かめられないためである
- 同じ関数の本物のテスト 1 件で一緒に通る呼び出しは、まとめて 1 件にしてよい (例: `isolatedMergeTree` の `init --bare` と `merge-tree`)
- ビルドの ID を取る `vite.config.ts` の `git rev-parse` は、テストの設定を読むたびに起動する。テストのコードではないので対象の外とする


| アダプタ | 呼び出し | テストのファイル |
| --- | --- | --- |
| `src/shared/workspace/git-cli.ts` | `fetch`、`worktree prune`、残っているものの確認の `rev-list --count @{u}..HEAD` と `remote` (同じ関数が呼ぶ `status --untracked-files=all`、`rev-parse --verify --quiet`、`rev-list --count HEAD --not --remotes` も一緒に通る)、プロジェクトのブランチの有無を確かめる `rev-parse --verify --quiet <参照>^{commit}` | `src/server/modules/workspace/adapter/git-cli.test.ts` |
| `src/shared/workspace/git-cli.ts` | 未 push の数え方 (`features/worktree-terminal.md`「消す」の 1〜4) の `cherry` と `merge-tree --write-tree`。merge は利用者の merge driver・属性・`merge.default` の設定を使わない | `src/server/modules/workspace/adapter/git-cli.test.ts` |
| `src/shared/workspace/git-cli.ts` | ブランチを消す `update-ref -d <参照> <先端>` と `config --remove-section branch.<名前>` (`features/worktree-terminal.md`「ブランチを消す」) | `src/server/modules/workspace/adapter/git-cli.test.ts` |
| `src/shared/workspace/git-cli.ts` | リモートのブランチの先端を読む `ls-remote --heads origin refs/heads/<名前>`、先端を条件にリモートのブランチを消す `push --force-with-lease=refs/heads/<名前>:<先端> origin --delete <名前>` (成功すると手元の追跡ブランチも消える。先端が違うと `stale info` で断られる)、既定ブランチに入っていないコミットを数える `rev-list <先端> --not refs/heads/<既定ブランチ> refs/remotes/origin/<既定ブランチ> <マージ済みの PR の head_commit>... <マージ承認済みのコミット>...` (`features/worktree-terminal.md`「ブランチを消す」) | `src/server/modules/workspace/adapter/git-cli.test.ts` |
| `src/shared/workspace/git-cli.ts` | 消した worktree を作り直すときに、リモートに同じ名前のブランチがあるかを読む `for-each-ref --count=1 refs/remotes/*/<名前>` (`features/worktree-terminal.md`「消した worktree を作り直す」) | `src/server/modules/workspace/adapter/git-cli.test.ts` |
| `src/server/modules/workspace/adapter/rg.ts` | `check-ignore --no-index` | `src/server/modules/workspace/adapter/rg.test.ts` |
| `src/shared/workspace/git-cli.ts` | 入力欄の `@` の候補のディレクトリの API が、作業ディレクトリの中で .gitignore で除く名前を判定する `check-ignore -z --stdin` | `src/server/modules/workspace/adapter/directory-routes.test.ts` |
| `src/runner/modules/flow/adapter/improvement-git.ts` | 手元の clone を決める `clone` (git の URL の設定が変わったら作り直す。`/` と `~/` で始まるパスはそのリポジトリを使う)、既定ブランチを求める `symbolic-ref` と `ls-remote --symref` (origin/HEAD があるとき・origin はあるが origin/HEAD が無いとき・origin が無いとき)、既定ブランチの先端を取る `fetch`、作業場所を任意のコミットで作る `worktree add --detach`、個人の指示の作業場所を対象のパスの下だけにする `sparse-checkout set --no-cone` (対象のパスごとのパターン。ディレクトリは `/agents/`、ファイルは `/single.md` の形。対象のパスに含まれない最上位のファイル (例: 対象が `agents/` のときの `README.md`) はチェックアウトされないことを確かめる)、改善案のコミットの `add -A -- <パス>` と `commit --no-verify -F -`、既定ブランチを進める `merge --ff-only`、ブランチを付け替える `update-ref` と消す操作 (`branch -D`)、作業場所を消す `worktree remove --force`、origin の無い clone での既定ブランチの反映 (未コミットの変更があれば失敗)、手元の clone の既定ブランチの fast-forward、反映中の改善案の後始末の `merge-base --is-ancestor`、アプリのブランチと既定ブランチを push する操作とリモートのブランチを消す push、リモートのブランチの有無を確かめる `ls-remote --heads`、差分を 3-way で当て直す `apply --3way --index` と衝突したファイルを求める `diff --name-only --diff-filter=U`、コミットのファイルの中身を読む `show <commit>:<path>`、差分のファイルと行 (これらの git の起動には、リポジトリのフックを実行しない `-c core.hooksPath=/dev/null` を付ける) (`features/improvements.md`「対象のリポジトリの手元の clone」「反映の手順」「改善案の持ち方と状態」) | `src/runner/modules/flow/adapter/improvement-git.test.ts` |
| `src/runner/modules/conversation/adapter/worktree-changes.ts` | 完了の知らせの受け付けで未コミットの変更を数える `--no-optional-locks status --porcelain=v1 -z --untracked-files=all` と、git が失敗したときに検査せずに完了を記録すること (`features/conversation-stage.md`「完了の知らせの受け付け」) | `src/runner/modules/pull-request/done-stage.integration.test.ts` |

- この 6 つのテストのファイルは、本物のリポジトリを一時ディレクトリに作る。リポジトリを用意する `init`・`add`・`commit` などの起動も、このファイルの中だけにある

**git を使っていたテストの手段**: テストのコードが git を起動して状態を作ったり確かめたりしていた箇所は、次の手段に替える。

- 前提の状態 (未コミットのファイル、未 push のコミット、既定ブランチに先に入ったコミット) は、Port の偽物の状態として作る
- git の呼び出しの前後に割り込む競合のテストは、割り込む場所で分ける。アダプタの中の git の呼び出しのあいだに割り込むものは、実行器の偽物の前後の処理でアダプタのテストに移す。Port の呼び出しのあいだに割り込むものは、Port の偽物の前後の処理で結合のテストに残す
- 「リポジトリにファイルが増えない」のような確かめは、`git status --porcelain` の代わりに、プロジェクトのディレクトリのファイルの一覧を前後で比べる
- rg が `.gitignore` を読むには、ディレクトリに `.git` があればよい。`git init` の代わりに `.git` のディレクトリを作る

### アプリの AI 呼び出しの利用量の記録

アプリの AI 呼び出し (`complete`) と改善案の AI のセッションの応答 (`open` で開いたセッション) が成功したら、ランナーは実行時の接続先と利用量を `completion_usage` に 1 行書く。呼び出しの後で設定が変わっても、実行時の情報で集計できるようにする (`features/project-settings.md`「利用量」)。

- 書くのは、組み立てで選んだ `AgentPort` (実物の振り分けか、`MANTRA_AGENT=fake` のときの偽物) を包む記録の部品である。会話の題名に渡す `AgentPort` も、包んだものにする。改善案の AI のセッションの利用量は、セッションを開いて応答を終えたときに、セッションの呼び出しの部品が書く。呼び出し元は記録の処理を持たない
- 行の値は次のとおりである
  - `id`: ULID
  - `agent` と `api_provider` は `CompleteParams.agent` と `CompleteParams.apiProvider`。セッションでは `OpenParams.agent` と `OpenParams.apiProvider`
  - `model` は `Completion.model`。セッションでは、応答の `turn_end` の `model`。実際のモデル ID を取得できなければ null とする
  - `purpose`: `CompleteParams.purpose` をそのまま入れる。セッションでは、呼び出しの用途 (`improvement_group` など) を入れる
  - `conversation_id`: `CompleteParams.conversationId`。無ければ null。セッションでは null
  - `input_tokens`、`output_tokens`、`cache_creation_input_tokens`、`cache_read_input_tokens`: `Completion.usage` の 4 つの値。セッションでは、1 回の応答 (1 つの `turn_end`。ツールの実行を含む) の利用量。同じセッションでやり直したときは、応答ごとに 1 行書く
  - 既存の `cost_usd` 列は新規の行では null のままにする。保存済みの行の金額は読み出さない
  - `created_at`: 呼び出しが返った時刻。セッションでは、応答を終えた時刻
- `conversationId` は利用量を 1 つの会話に結び付けるときに渡す。題名、定期レポート、教訓を拾う呼び出しが該当する。タスクの分類は、同じエージェント・接続先・実行時のモデルで複数の会話をまとめられるため、会話 ID は渡さない。教訓をまとめる呼び出し、改善案の AI のセッション、ハーネスの差分の検査も会話 ID は渡さない。改善案の AI のセッションは、組分け・差分の作成・コメントへの返信・失敗を AI と直す会話・載せ替え・当て直し・基準の見直しである。AI の選び方は `features/agent.md`「エージェントとモデルの選び方」に従う
- 失敗した呼び出し (中断、期限切れ、エラー) は書かない。使ったトークン数が返らないためである
- 書き込みに失敗しても、呼び出しの結果はそのまま呼び出し元に返し、失敗をログに残す
- 行を書くときに、`created_at` が 30 日より古い行を消す。利用量の画面が読むのは直近 7 日だけである

決定: アプリの AI 呼び出しの利用量は、会話の記録ではなく専用の表 `completion_usage` に書く
理由: 教訓をまとめる呼び出し・改善案の処理・ハーネスの差分の検査は、どの会話にも属さない。会話の記録には会話の ID が要るので書けない
採らなかった案: `settings` に用途ごとの合計を足し込む (期間で区切れず、直近 5 時間と 7 日を出せない)

### ランナーの再起動

規則は DESIGN.md「横断規約 > ランナーの再起動」参照。ランナーは起動時に次を行う。

**残った子プロセスを止める**: ランナーは、Claude Code の子プロセスを SDK の `spawnClaudeCodeProcess` で起動し、PID を状態のディレクトリの `runner/children` に 1 行ずつ書く。Codex の app-server のプロセスの PID も同じファイルに書く (`features/agent.md`「Codex の実行」)。起動時はこのファイルの PID のうち、生きていてコマンドが Claude Code か Codex の app-server のものに SIGTERM を送る。5 秒たっても残るものには SIGKILL を送り、ファイルを空にする。`spawnClaudeCodeProcess` で PID を取れないときは、`ps` の一覧から、引数に保存済みの `session_id` を含む Claude Code のプロセスを探して止める。

子プロセスの PID は `spawnClaudeCodeProcess` の戻り値から取得する。この方法で止めた会話も、保存した識別子で再開する (PoC `runner-child-cleanup`)。

**会話の状態を直す**: 子プロセスを止めたあと、会話ごとに次のように扱う。会話の種類で扱いを分けない。

| 再起動の前の状態 | 扱い |
| --- | --- |
| `working` / `waiting_answer` / `waiting_permission` | `stopped` (`restarted`、`previous_run_state` に前の状態) を書き、指示が届くまで動かさない |
| `idle` で、`background_tasks` が 1 以上 | 同上。`previous_run_state` は `idle` になる |
| `usage_limited` | `resets_at` の 1 分後にタイマーを張り直す。終了した会話 (完了・設計完了・取り下げ) と、そのスレッドには張らない |
| `idle` で `background_tasks` が 0 / `stopped` / `failed` | 何もしない |

- `stopped` (`restarted`) には、再起動の前の `background_tasks` を `background_tasks` に入れる。0 なら省く。書いたあと、すべての会話の `background_tasks` を 0 に、`background_wait` を null にする。子プロセスを止めると、バックグラウンドのタスクも終わっているためである
- 会話の状態を直したあと、`conversation_merge_approvals` の `merging_started_at` が入った行を調べる。`merged_at` がある行は進み具合だけを空にし、`merge_failed_issues` に `issues` のすべての番号を入れる。無い行は進み具合を空にして `merge_error` に「マージの途中でランナーが止まりました。もう一度マージしてください。」を書く。どちらも `merge` の知らせを出す。どちらの行の `conversation_merge_queue` の行も消す。`queued_at` が入っている列の行は残し、起動後に列の処理を始める (`features/merge-approval.md`「マージの進み具合と失敗の記録」)
- PR の自動マージの記録 (`conversation_pr_merges`) も調べ、`state` が `merging` の行は `waiting_human` (`merge_rejected`) にし、`fixing` と `creating` の行は直接 `waiting_human` (`ai_stopped`) にする。`waiting_ci` の行はそのまま続ける。PR の行が merged で自動マージの記録が残っている行は、承認の行の `merged_at` があり工程が `done` なら完了の後始末 (`merge_failed_issues` が空なら `issues` のすべての番号を入れ、記録を消す) を行い、まだなら記録を残して次の確認で完了の手順をやり直す (`features/merge-approval.md`「PR を出して CI がパスしたらマージする」)
- 子プロセスを止めたら、すべての会話について、最後の `background_tasks` の記録にあるコマンドのうち終わりの記録が無いものに `background_command_ended` (`stopped`) を書く。`stopped` (`restarted`) を書かない会話 (反応なしのタスクだけが残る会話、`failed`、`usage_limited`) でも、動いていたコマンドは止まったになる
- 最後の `stopped` が `background_tasks` を持つ会話では、再開の文 (開発者の再開と、利用枠が戻ったときの自動の再開) の後ろに次の文を足す。`background_tasks` を持つのは、再起動の `stopped` と、本書「バックグラウンドのタスクの数」がタスクも止まるとした `stopped` である。AI がもう届かない結果を待ち続けないためである。開発者が自分で書いた指示には足さない。足す文は、文を送るときの会話のエージェントで分ける

  Claude Code の会話:

  ```text
  バックグラウンドのタスク (サブエージェント、Monitor、バックグラウンドのコマンド) も止まり、その結果は届きません。止まったサブエージェントは、SendMessage で同じサブエージェントに続きを頼むと、止まる前の文脈のまま続きから動きます。ほかのタスクは、必要なら起動し直してください。
  ```

  Codex の会話:

  ```text
  バックグラウンドのタスク (サブエージェント、Monitor、バックグラウンドのコマンド) も止まり、その結果は届きません。必要なら起動し直してください。
  ```

  理由: Claude Code は、止まったサブエージェントの記録をセッションに残す。再開した会話の AI が `SendMessage` で続きを頼むと、同じサブエージェントが止まる前の文脈で続きから動く (PoC `agent-sdk-subagent-restart`)。起動し直すと、サブエージェントは途中までの作業を最初からやり直す。Codex には、止まったサブエージェントを続きから動かせる根拠が無いので、起動し直す案内だけにする

  採らなかった案: どの会話にも起動し直す案内だけを送る (AI がサブエージェントを起動し直し、途中までの作業を捨てる)。止まったサブエージェントの名前と ID を文に並べる (AI は起動したときのツールの結果で名前と ID を知っている)

- 止まった会話の扱いは `features/conversation.md`「停止・割り込み・再開」に従う
- 再起動と停止で、保留していた質問の待ちは消える。待ちの消えた質問に回答が届いたら、ランナーは回答を指示の文にして送る。回答に画像があれば、その発言にも画像を付ける (`features/question-answer.md`「回答に画像を添える」)。受付時に `answer` (`as_message: true`) を記録する。その場で届けるときは `user_message` (`origin: "answer_text"`) も書く。預かったときは、ほかの指示と同じく配達時に `user_message` を書く
- 指示の文は、質問ごとに「Q: <質問の文>」と「A: <回答>」を並べ、質問の間に空行を入れる。秘密の回答の伏せ字は `features/agent.md`「質問と許可の確認」に従う
- 待ちの消えた許可の確認に答えると、409 を返す。`message` は「AI を動かすプロセスが再起動したため、この確認は無効になりました。指示を送って続けてください。」とする
- 再開は、保存した `session_id` と `cwd` で `open` し、「再開」の文を送る (「再開と利用枠の戻り」)
- 届く前の指示は、再起動では消さない。止まった会話の分は、開発者が届けるまで残す
- 反映中 (`applying`) のまま残った改善案と、コメントへの返信の途中 (`replying_since` が残る) の改善案は、`features/improvements.md`「改善案の持ち方と状態」の起動時の後始末に従って直す

### 送った発言の取り消し

`features/conversation.md`「送った発言の取り消し」の、ランナーでの作りを決める。作りは PoC `agent-sdk-retract` (FEASIBILITY.md「PoC 結果」) で確かめた。

- SDK は、ランナーが `AgentSession.send` の `uuid` に渡した UUID (本書「番の始まりの番号」) を、会話の記録の発言の uuid にそのまま使う。取り消せる発言 (同書の表の条件に当たるもの) を届けるときは、`user_message` の `retract` に次を書く
  - `sdk_uuid`: 渡した UUID
  - `resume_at`: 作り直しの位置。最新の `agent_changed` より後で対象の発言より前の記録から、最後の主の会話の記録を探す。対象は `parent_tool_use_id` を持たない `assistant_text`・`tool_use`・`tool_result` である。その元の uuid (`sdk_uuid` の `:text:0` などを付ける前の値) を使う。`turn_end`、サブエージェントの記録、`subagent_started`・`subagent_ended` の uuid は、SDK の会話の鎖に無いので使わない。記録から求めるので、ランナーを再起動しても変わらない
  - `turn_id`: Codex の会話で、発言の始まりの知らせ (`prompt_started`) が持つ番の ID。届いたときに書き足す。Claude Code の会話では書かない
  - `first`: 届ける前の `session_id` が空だったか (現在のセッションの最初の発言か)
  - `before`: 届ける前の `run_state`・`stop_reason`・`resets_at`
- 次の発言は取り消せない種類に入れ、`retract` を書かない
  - SDK が始めた番の途中に届けた発言 (本書「番の始まりの番号」)
  - `first` が偽で `resume_at` を求められない発言
  - 届けたときに、動いているバックグラウンドのタスクがある会話への発言。作り直しで実行を閉じると、SDK がタスクを止めるためである
  - `client_id` を持たない発言。取り消しの操作は `client_id` で発言を指すので、取り消せない

取り消しの操作を受けたら、ランナーは会話の操作の列の中で、次の順に行う。

1. 判定: `seq` があれば、`client_id` と `seq` が一致する発言を選ぶ。番号が無ければ、その送信 ID の最新の発言を選ぶ。対象の発言が無いか取り消し済みなら 404 にする。対象に `retract` があり、発言の番号が `agentRevision` より大きいことを確かめる。受付から 5 秒以内で、以後に AI の最初の記録 (`assistant_text`・`tool_use`・`question`・`permission_request`) が無ければ進む。条件を満たさなければ 409 にする
2. 中断: その発言の始まりの知らせ (`AgentOutput` の `prompt_started`) が届くのを待ってから、`interrupt()` を呼び、番の出力が終わるのを待つ。知らせの前に中断を呼んでも、SDK は番を止めないためである。中断のあいだの出力は、ふだんどおり記録する。ただし、AI の最初の記録が無いまま届いた `turn_end` は記録しない。取り消した番の利用量と経過時間は数えない
3. 判定し直し: 中断を待つあいだに 1 の記録を保存していたら、取り消さない。そのあとの `turn_end` と `stopped` は、止める操作と同じに記録し、会話を `stopped` (`user`) にする。409 (「AI が応答を始めたので、取り消せません。AI を止めました」) にする
4. 作り直し: 実行を閉じる。`first` が偽なら、`resumeAt` に `{ sessionAt: resume_at, dropsTurn: sdk_uuid }` (Codex の会話では `turnId: turn_id` も) を渡して開き直し、`initializationResult()` を待って作り直しが通ったかを確かめる。`first` が真なら、`session_id` を空にし、次の発言で新しい会話として開く
5. 作り直しが断られたら (`Resume rejected by --resume-drops-turn:` か `No message found with message.uuid of:` で始まる失敗。Codex の会話では作り直しの失敗のすべて)、`resume` だけで開き直し、会話を `stopped` (`user`) にして `stopped` を書き、409 にする
6. 記録: `retracted` を書き、`run_state`・`stop_reason`・`resets_at` を `before` に戻す。`before` が利用枠切れで、戻る時刻が先なら、利用枠の戻りのタイマーを付け直す。`first` が真で、エージェントの変更を記録しておらず、開発者が題名を変えていない (`title_edited_at` が空) 場合は、最初の指示から付けた題名を空に戻す (次に届いた発言から付け直す)
7. 書きかけへの戻し: 取り消した発言の文と画像を書きかけに戻す。戻し方は、預けた指示を取り消したときと同じにする (`features/conversation.md`「指示を届ける規則」)

2 で番を中断したら、7 まで途中で抜けない。中断した番の `turn_end` は記録しないので、途中で抜けると会話が `working` のまま、動く番の無い状態で残るためである。

- 中断のあとに取り消しの要求の呼び出し側が切れても (IPC の期限切れや要求の中断)、取り消しは最後まで行う。戻した書きかけは配信で画面に届く
- 4 から 7 のあいだで失敗したら (実行を開けないなど)、5 と同じに会話を `stopped` (`user`) にして `stopped` を書き、操作の失敗を返す

- 作り直しは、次の発言を届けるまで SDK の記録に残らない。最後の `retracted` が現在のセッションにあり、その後の `user_message` が無ければ、実行を開くたびに同じ `resumeAt` を渡す。ランナーの再起動や実行を手放したあとも同じである
- 取り消しの受付には `agentRevision` を使う。再開位置と作り直しの記録を探すときは、最新の `agent_changed` だけを境にする。接続先やモデルを替えても同じセッションが続くため、切り替え直後の発言を取り消すときは変更前の発言まで戻れる
- 作り直した直後に SDK が出す、空の `result` (`success`) は番の終わりとして扱わず、記録しない。扱うと、6 で戻した `run_state` が崩れる
- `retracted` を書いた `client_id` に、同じ `client_id` の送信が届いたら、初回の結果を返さずに 409 にする (`features/conversation.md`「POST /api/conversations/:id/messages」)
- 取り消したあいだに預けられた指示 (ほかのタブからの送信) は届けずに残す。番が `stopped` で終わったときと同じに、開発者が届ける (本書「届く前の指示と番の終わり」)
- `retracted` が指す `user_message` は、記録を読むすべての処理で無いものとして扱う。画面の表示、最初の指示と題名 (`features/conversation.md`「会話の題名」)、会話を開いたときの位置 (`features/recap.md`)、番の始まりの番号 (本書「番の始まりの番号」)、一覧のセクション分け (`features/inbox.md`)、作業時間 (`features/work-monitor.md`「作業の状況の求め方」) が当たる
- 題名の要約は、題名を書く前に、その `user_message` に `retracted` が書かれていないかを確かめる。書かれていれば題名を書かない。次に届いた発言が、新しい最初の指示になる
- 一覧の行と通知は、戻した `run_state` から計算し直す。取り消した発言で一覧が作業中に移っていれば、元のセクションに戻る

### 再開と利用枠の戻り

- 実装の指示と AI が作った会話の最初の指示で応答がない場合は、手動でも利用枠の回復時でも `features/design-implementation.md`「確定後の再開」に従う。通常の再開の操作は、`resumed` を書き、アプリが決めた文「中断したところから続けてください。」だけを `user_message` (`origin: "resume"`) として送る。最後の `stopped` が `background_tasks` を持つときは、本書「ランナーの再起動」の文を後ろに足す。利用枠の戻りの自動の再開でも同じである。届く前の指示は残し、再開した番が正常に終わってから届ける
- `usage_limited` の会話は、`resets_at` の 1 分後にタイマーで再開する (`resumed` の `by: "usage_limit"`)。その時刻が過ぎていたら、起動の直後に再開する。終了した会話 (工程が `done`・`design_completed`・`withdrawn`) とそのスレッドでは、タイマーを張らず、自動では再開しない
- `resets_at` が無いときは、15 分ごとに再開を試みる。再開して再び利用枠切れになったら、新しい `resets_at` でタイマーを張り直す
- 開発者の再開を受け付けた番が応答に戻る前に利用枠切れになった場合も、その停止にタイマーを張る。期限に達したら、同じ停止の会話が開いていることを確かめてから再開する
- 枠が戻っても終了したままなら、再開の受付から 15 秒まで応答に戻るのを待つ。15 秒は、IPC の応答待ち 10 秒と SQLite の更新待ち 5 秒を合わせた時間である
- ストックで受け付けた指示は、受付から 30 秒まで応答に戻るのを待つ。IPC の応答待ち 10 秒とストック送信結果の照合待ち 20 秒を合わせた時間である
- `credits_required` で止まった会話は、自動では再開しない
- 自動で再開したときは、`notice` を出さない。作業中の表示に戻ることで分かるためである (`features/notices.md`「出さない知らせ」)
- 実行を手放す操作 (`release`) は、その会話の利用枠の戻りを待つタイマーも外す。完了・取り下げ・削除する操作で予約を使う場合は、予約中だけタイマーを止める。終了や削除が確定せず、会話も親も終了していなければ、解除後に同じ予定時刻から待ち直す。期限を過ぎていれば解除後に試す (`features/conversation-lifecycle.md`)
- ランナーは書き込みトランザクションで同じトークンの予約を削除する。削除に失敗したら、同じトランザクションで期限を確認する。予約が有効な場合やロックを取れない場合は削除を再試行する。削除か期限切れを確かめるまで、会話の直列処理とタイマーの一時停止を保つ
- 終了を確定したとき、画面のサーバーは利用枠切れの会話とスレッドの最後の記録番号を保存する。ランナーは、番号が一致する間は予約の解除や再起動で古いタイマーを張り直さない

### マイグレーション

- Drizzle Kit で SQL を生成し、`src/shared/db/migrations/` に置く。テーブルの定義は `src/shared/db/schema.ts` に置く
- 両方のプロセスは、起動時にデータベースを開き、`PRAGMA journal_mode = WAL`、`PRAGMA busy_timeout = 5000`、`PRAGMA foreign_keys = ON` を設定する
- 当てるあいだだけ、状態のディレクトリの `db.lock` の排他のロックを取る。当て終えたらすぐに外し、動いているあいだはロックを持たない (DESIGN.md「データスキーマ」)
- ロックの取り方と、取れないときに起動を失敗させるまでの時間は `features/operations.md`「データベースのロック」が持つ
- 未適用の分は、ロックの中の `BEGIN IMMEDIATE` のトランザクションで当てる。当て済みの記録を見て、当てる分が無ければ何もしない
- 当てるのに失敗したら、ロールバックしてロックを外し、プロセスの起動を失敗させる。理由はログに出す
- 動いているプロセスはロックを持たないので、画面のサーバーの入れ替えは、動いているランナーを待たない (BR-069)
- バックアップからの復元は、2 つのプロセスを止めてから行う。手順は `features/operations.md` が持つ
- ランナーは起動のときに、旧い形で保存した会話の記録を 1 回だけ縮める。`tool_result` の本文を `content_z` に移して `lines` を入れ、`tool_use` の入力を表示に要る項目だけにする。済んだ印は `settings` の `conversation_events_storage_compacted` に持ち、印があれば何もしない。途中で止まっても、もう一度起動すれば残りを縮める

### ログ

項目と出さないものは DESIGN.md「横断規約 > ログ」参照。本書は書き方と出す場面を決める。

- ロガーは `src/shared/log.ts` に 1 つ作り、両方のプロセスが使う。出力は標準出力に 1 行 1 件の JSON とする
- 項目は `time` (ISO 8601)、`level` (`debug` / `info` / `warn` / `error`)、`component`、`message` と、`conversation_id`、`error` に限る。ほかの項目を足せない形の関数にして、本文が紛れ込まないようにする
- `error` はエラーの名前とメッセージにする。スタックは `debug` のときだけ出す。認証情報や環境変数の値は、子プロセスのエラーやスタックに含まれていてもログに出さない
- 出す水準は環境変数 `MANTRA_LOG_LEVEL` で決める (`features/operations.md`「環境変数」)
- `component` は `server.api`、`server.ws`、`server.runner-link`、`runner.ipc`、`runner.agent`、`runner.recovery`、`db.migrate` とし、ほかの機能が足すときは `<プロセス>.<コンテキスト>` の形にする

| 場面 | `level` | `component` |
| --- | --- | --- |
| 起動と終了、待ち受けの開始 | `info` | 各プロセスの入口 |
| ランナーへの操作の受け付けと結果 (本文は出さない) | `info` | `runner.ipc` |
| 番の終わり (`subtype`、時間) | `info` | `runner.agent` |
| 「デフォルト」の Claude Code の利用枠の知らせ (受け取ったままの形) | `info` | `runner.agent` |
| 利用量の問い合わせ、モデルの一覧、設定の読み取りの失敗 (`features/status-line.md`) | `warn` | `runner.agent` |
| 止まった理由 | `warn` | `runner.agent` |
| 再起動のときに止めた子プロセスと、直した会話 | `info` | `runner.recovery` |
| ランナーとのつながりの切断と回復 | `warn` | `server.runner-link` |
| 例外を境界で捕まえたとき | `error` | 捕まえた場所 |

## API

利用者向けの API (`/api`) は持たない。会話の API は `features/conversation.md`、配信の `/ws` は「配信」節と DESIGN.md「横断規約 > 配信」が正本である。プロセスの間の口は「画面のサーバーからランナーへの操作」と「ランナーからの知らせ」に書いた。

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 記録・操作・知らせ・配信の形 | 共有のスキーマ | `src/shared/events.ts`、`src/shared/ipc.ts`、`src/shared/ws.ts` | 足す |
| 偽物の台本の形 | 共有のスキーマ | `src/shared/agent-script.ts` | 足す |
| テーブルの定義、接続の設定、マイグレーションの当て方 (ロックを取って呼ぶのは `features/operations.md` の `startup.ts`)。生成した SQL はマイグレーションのディレクトリに置く (上の「マイグレーション」) → 全テーブル | 共有 (インフラ) | `src/shared/db/schema.ts`、`src/shared/db/open.ts`、`src/shared/db/migrate.ts` | 足す |
| 環境変数の読み取りと、起動を失敗させる検査 (`features/operations.md`「環境変数」) | 共有 | `src/shared/env.ts` | 足す |
| `gh` の実行器と、その偽物の台本の形 | 共有 (インフラ) | `src/shared/gh/gh-runner.ts`、`src/shared/gh/scripted-gh.ts`、`src/shared/gh-script.ts` | 足す |
| git と `gh` を実行する口の土台。実行の口と偽物への差し替えだけを持ち、各機能が自分の関数を足す | インフラ | `src/shared/workspace/git-cli.ts`、`src/runner/modules/pull-request/adapter/gh-pull-requests.ts` | 足す |
| ロガー | 共有 | `src/shared/log.ts` | 足す |
| ランナーの起動の順序と組み立て | ランナーの入口 | `src/runner/main.ts`、`src/runner/app.ts` | 足す |
| ソケットの待ち受け、`GET /changes` の受け付け、終了時に新しい操作を断る処理 | インフラ (ランナー) | `src/runner/modules/conversation/adapter/ipc-socket.ts` | 足す |
| 操作の振り分けと、予期しない失敗の 500 の応答 | インフラ (ランナー) | `src/runner/modules/conversation/adapter/ipc-routes.ts` | 足す |
| 知らせの流れ | インフラ (ランナー) | `src/runner/modules/conversation/adapter/change-feed.ts` | 足す |
| AI の Port と出力の型 | ドメイン | `src/shared/agent-port.ts` | 足す |
| 会話の AI の設定変更で取り消しの受付を締め切り、同じセッションの再開位置と作り直しの記録を読む → conversation_events | ドメイン、ユースケース、インフラ | `src/runner/modules/conversation/domain/retract.ts`、`src/runner/modules/conversation/usecase/retract.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 画像を読み書きする Port と画像の型 | ドメイン | `src/shared/images/ports.ts` | 足す |
| 画像の保存と読み取り (`image_blobs`、`conversation_images`)、PNG の可逆 WebP への変換、同じ中身の画像の共有 | 共有 | `src/shared/images/store.ts` | 足す |
| ランナーの画像の読み書きの口を共有の保存処理につなぐ。ツールの結果の画像の書き込みと、送る指示の画像の読み取り | インフラ | `src/runner/modules/conversation/adapter/image-store.ts` | 足す |
| 画面のサーバーの画像の保存と読み取り、削除する会話で参照の無くなった画像の削除 | インフラ | `src/server/modules/conversation/adapter/dependencies.ts`、`src/server/modules/conversation/adapter/lifecycle-dependencies.ts` | 足す |
| 出力から記録への写し、状態の移り変わり、止まった理由の判定 | ドメイン | `src/runner/modules/conversation/domain/event-mapping.ts`、`src/runner/modules/conversation/domain/run-state.ts`、`src/shared/conversation/stop-reason.ts` | 足す |
| 開始・送信・停止・再開・分岐・回答・許可・手放す → `conversations`、`conversation_events`、`queued_instructions`、`pending_answers`、`questions` | ユースケース | `src/runner/modules/conversation/usecase/start.ts`、`src/runner/modules/conversation/usecase/send.ts`、`src/runner/modules/conversation/usecase/stop.ts`、`src/runner/modules/conversation/usecase/resume.ts`、`src/runner/modules/conversation/usecase/fork.ts`、`src/runner/modules/conversation/usecase/answers.ts`、`src/runner/modules/conversation/usecase/permissions.ts`、`src/runner/modules/conversation/usecase/release.ts`、`src/runner/modules/conversation/usecase/deliver-queue.ts` | 足す |
| 再起動のときの直し → `conversations`、`conversation_events` | ユースケース | `src/runner/modules/conversation/usecase/recover.ts` | 足す |
| バックグラウンドのタスクの数え方 (受けた集合・活動・番の終わり・時計から、持っているタスク、生きているか、終わったタスク、数、待っている内訳を返す純粋な関数) | ドメイン | `src/runner/modules/conversation/domain/background-tasks.ts` | 作る |
| 数と内訳を会話ごとに当てて書き、15 分・30 分・60 秒の待ちを持つ。活動をタスクに引き当て、記録 `background_tasks` を書く → `conversations` (`background_tasks`、`background_wait`)、`conversation_events` | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| `conversations.background_wait` の列を足すマイグレーション (`drizzle-kit` が作る次の番号のファイル) とスキーマ、記録 `background_tasks` と内訳の形、知らせと配信の `background_tasks` と `background_wait` | 共有のスキーマ | `src/shared/db/schema.ts`、`src/shared/events.ts`、`src/shared/ipc.ts`、`src/shared/ws.ts` | 足す |
| SDK の `background_tasks_changed` の種類と親、`task_started` の `tool_use_id`、`task_progress`・`task_updated`・`tool_progress` の写し | インフラ | `src/shared/agent-port.ts`、`src/runner/modules/conversation/adapter/sdk-message-mapping.ts` | 足す |
| 偽物の台本の `background` の段の `type` と親、`progressBackground` | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 再起動のときに内訳を null にする → `conversations` (`background_wait`) | ユースケース | `src/runner/modules/conversation/usecase/recover.ts` | 足す |
| 番の始まりの番号 (本書「番の始まりの番号」)。SDK が始めた番の番号を持ち、指示を届けたら指示の番号に替える | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 質問と許可の確認を受け付ける番 (本書「質問と許可の確認を受け付ける番」)。`question()` と `askPermission()` の受け付けの条件に SDK が始めた番を足す。番が動いていないときの会話の AI の要求を、番が動き出すまで待たせ、出力の流れの終わりと実行の替わりで断る。SDK が始めた番で割り込みに失敗したら、割り込みを受けた印を戻す (`deliver` の割り込みの失敗の処理) | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 質問と許可の確認の要求の `fromSubagent` と、`canUseTool` の `agentID` からの写し | ドメインとインフラ | `src/shared/agent-port.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| `question()` をアプリのツールの処理からも呼べるようにする (質問の記録と回答待ちの保留は `src/runner/modules/conversation/usecase/ask-developer.ts` が持つ) | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 偽物の `ask` の段が断られたときに、断りの文を覚えて次の段へ進む | インフラ | `src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 偽物の AI が、番の途中で受けた指示の段を同じ番に差し込む (本書「偽物 (`ScriptedAgent`)」) | インフラ | `src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 利用枠の戻りを待つタイマー | ユースケース | `src/runner/modules/conversation/usecase/usage-limit-timer.ts` | 足す |
| 接続先に応じた利用枠の問い合わせと保存 → settings (`usage.rate_limit` と接続先別の利用枠) | ユースケース | `src/runner/modules/conversation/usecase/record-rate-limit.ts`、`src/runner/modules/conversation/usecase/usage-windows.ts`、`src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 記録の保存 → `conversation_events`、`conversations` | インフラ (Repository) | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| SDK の実物と、SDK のメッセージからの写し | インフラ | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts`、`src/runner/modules/conversation/adapter/sdk-message-mapping.ts` | 足す |
| サブエージェントの起動を常に裏で動かす PreToolUse のフック (`Agent`・`Task` の入力の `run_in_background` を `true` に書き換える) | インフラ | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| 分岐で、`dir` を付けた `forkSession` が失敗したら `dir` を外して呼び直す | インフラ | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| サブエージェントの記録の写しと、`agent_tool_use_id` を記録から引く処理 (「サブエージェントの記録」) → `conversation_events` (`subagent_started`、`subagent_ended`) | ドメインとユースケースと Repository | `src/runner/modules/conversation/domain/event-mapping.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 書きかけを消す記録の判定 (`parent_tool_use_id` が空の発言と番の終わり)。ランナーと画面が同じ判定を使う | 共有 | `src/shared/events.ts` | 足す |
| 書きかけを消す合図と、会話の AI の発言を読む処理を、`parent_tool_use_id` が空の発言に限る | ランナーの入口とドメインと UI | `src/runner/app.ts`、`src/front/lib/conversation/session.ts` | 足す |
| 偽物の台本の `subagent` の段と `finishSubagent` | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 偽物 | インフラ | `src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 偽物の `shell` の段のコマンドの実行の口 (既定は `/bin/sh -c`) | インフラ | `src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| git の Port の偽物 (画面のサーバーとランナーの Port が共有する状態、台本、前後の処理、呼び出しの記録) | テストの補助 | `src/test/fake-git.ts` | 作る |
| git の実行器の偽物 (順に使う応答、前後の処理、呼び出しの記録) | テストの補助 | `src/test/scripted-git.ts` | 作る |
| worktree の削除の記録の git の操作を、Port のメソッドに移す | インフラ | `src/server/modules/workspace/adapter/worktree-removal-storage.ts`、`src/server/modules/workspace/domain/worktree-ports.ts` | 足す |
| git の Port を外から受け取る口 | 画面のサーバーとランナーの組み立て | `src/server/app.ts`、`src/runner/app.ts`、`src/runner/git-ports.ts`、`src/server/modules/workspace/adapter/worktree-dependencies.ts`、`src/server/modules/workspace/adapter/project-dependencies.ts`、`src/server/modules/conversation/adapter/lifecycle-dependencies.ts`、`src/server/modules/workspace/adapter/dependencies.ts` | 足す |
| ファイルの検索の `ls-files` と `check-ignore` を `GitRunner` で起動する | インフラ | `src/server/modules/workspace/adapter/rg.ts` | 足す |
| ターミナルのジョブを止める処理 (`stopTerminalJobs`) を外から受け取る口 | インフラ | `src/server/modules/workspace/adapter/pty-session.ts` | 足す |
| タイムラインの知らせの型と配信、ファイル監視の配線の削除 | アダプター・共有 | `src/server/runtime.ts`, `src/server/ws-hub.ts`, `src/shared/ipc.ts` | 足す |
| Claude Code の設定の解決・計画ツールの除外・番の途中の催促を届ける口 | アダプター・ドメイン | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts`, `src/shared/agent-port.ts` | 足す |
| 一覧だけを取る呼び出し (Port の `commands`、実物と偽物)。`init` の出力からスキルとコマンドの一覧を外す | ドメインとインフラ | `src/shared/agent-port.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts`、`src/runner/modules/conversation/adapter/sdk-message-mapping.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts`、`src/shared/agent-script.ts` | 足す |
| 候補の一覧の取り方 (実行の一覧、覚えた一覧、裏で取る呼び出しを同じ組で 1 本にまとめる、失敗を 1 回だけ返す) と、その操作の応答の形 | ユースケースとインフラ (ランナー) | `src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/adapter/command-cache.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts` | 足す |
| アプリのツールの登録 | ユースケース | `src/shared/agent-tools.ts` | 足す |
| 子プロセスの記録と停止 | インフラ | `src/runner/modules/conversation/adapter/child-processes.ts` | 足す |
| 時計とタイマー | ドメインの Port と実物 | `src/shared/clock.ts`、`src/runner/modules/conversation/adapter/system-clock.ts` | 足す |
| データベース・配信・ランナーとのつながりを 1 つ持つ場所 | 画面のサーバーの組み立て | `src/server/runtime.ts` | 足す |
| ランナーへの操作の呼び出しと、知らせの受け取り | 画面のサーバーの組み立て (インフラ) | `src/server/runner-link.ts` | 足す |
| `/ws` の受け口、購読、再送、いま見ているもの → `conversation_events` (読み取り) | 画面のサーバーの組み立て (インフラ) | `src/server/ws-hub.ts` | 足す |
| 知らせ `conversation` に記録の種類 (`type`) を足し、ランナーが保存した記録の種類を入れる | 共有のスキーマ・配線 | `src/shared/ipc.ts`, `src/runner/app.ts` | 足す |
| 知らせ `conversation_parts` の `pull_requests` を受けて、`inbox` の `changed` と、`conversation:<id>` の `changed` (`parts` に `stage`) を出す | 共有のスキーマ・画面のサーバーの組み立て | `src/shared/ipc.ts`, `src/server/ws-hub.ts` | 足す |
| 会話の作成で worktree の準備の行を同じ取引で足し、準備中と失敗のあいだは指示を預けて届く前の指示を送る操作を断る → conversations, worktree_preparations, queued_instructions | 共有のスキーマ・ユースケース・インフラ | `src/shared/ipc.ts`、`src/runner/modules/conversation/usecase/start.ts`、`src/runner/modules/conversation/usecase/send.ts`、`src/runner/modules/conversation/usecase/deliver-queue.ts`、`src/shared/conversation/store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| `changed` の `parts` に `workspace` を足し、worktree の準備の状態を配る | 共有のスキーマ・画面のサーバーの組み立て | `src/shared/ipc.ts`、`src/shared/ws.ts`、`src/server/ws-hub.ts` | 足す |
| 知らせから `inbox` の `changed` を出すかの判定 (「配信」の表) と、会話ごとの最後の `run_state` | 画面のサーバーの組み立て (インフラ) | `src/server/ws-hub.ts` | 足す |
| 通知の再計算を、通知に関係する `parts` の知らせのときだけ行う (「配信」の表)。通知に関係しない `parts` でも `inbox` の `changed` は出す | 画面のサーバーの組み立て (インフラ) | `src/server/ws-hub.ts` | 足す |
| `parts` ごとの `inbox` の `changed` と通知の再計算の有無のテスト (通知に関係しない `parts` では通知の記録と取り下げが変わらず、`threads` で閉じたスレッドの通知が取り下げられ、`background_tasks` で指示待ちの通知が出ること) | テスト | `src/server/ws-hub.test.ts`、`src/server/modules/inbox/adapter/notifications.test.ts` | 足す |
| 本番のデータの複製で、1 ターン分の知らせでの通知の再計算の回数と、通知の記録と照合用の記録の一致を確かめる計測のテスト | テスト | `src/server/modules/inbox/adapter/notifications-performance.integration.test.ts` | 作る |
| 既読の位置を進めたときの一覧への知らせ (通知を再計算せず、一覧の行があり区分が `working` でないときだけ `inbox` の `changed` を出す) と、スレッドを読んだときの親の会話の知らせ (`threadRead(parentId)`。通知を再計算せずに `inbox` の `changed` と `conversation:<親>` の `changed` (`parts` に `threads`) を出す) | 画面のサーバーの組み立て (インフラ) | `src/server/ws-hub.ts` | 足す |
| 会話 1 件とその子のスレッドの行の区分 (一覧の行を組み立てるときと同じ判定を当てる。プロジェクト全体の会話や一覧のイベントの読み込みは読まない。文章の質問の判定で `conversation_events` を読むことがある) → conversations, questions, conversation_pull_requests, conversation_merge_approvals, conversation_pr_merges, conversation_events | インフラ (Repository) | `src/server/modules/inbox/adapter/inbox-repository.ts`、`src/server/modules/inbox/domain/ports.ts` | 足す |
| 既読の位置が進んだときだけ知らせ、スレッドの既読が進んだときは親の会話の `threadRead` を知らせる | ユースケース・ドメイン | `src/server/modules/recap/usecase/save-read.ts`、`src/server/modules/recap/domain/ports.ts`、`src/server/modules/recap/adapter/repository.ts`、`src/server/main.ts`、`src/server/dev.ts` | 足す |
| 既読の位置の保存で通知を再計算せず、区分が `working` のときは `inbox` の `changed` を配らないこと、実行中でない会話とスレッドの読み直しの単体テスト | テスト | `src/server/ws-hub.test.ts`、`src/server/modules/recap/adapter/http.test.ts` | 足す |
| 本番のデータの複製で、`POST /read` の時間と、通知の再計算の回数、`inbox` の `changed` の有無を確かめる計測のテスト | テスト | `src/server/modules/recap/adapter/read-performance.integration.test.ts` | 作る |
| 画面の `/ws` の接続、購読、つなぎ直し | UI | `src/front/lib/realtime.ts` | 足す |
| 主の発言の ID とモデル、子の発言の ID を受け取り、履歴を読む `SubagentHistory` を実装する | ドメインとインフラ | `src/shared/agent-port.ts`、`src/runner/modules/conversation/adapter/sdk-message-mapping.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| その回の発言だけを ID ごとに照合し、確定した 4 区分をモデル別に足す純粋な関数 | ドメイン | `src/runner/modules/conversation/domain/subagent-tokens.ts`、`src/runner/modules/conversation/domain/subagent-tokens.prop.test.ts` | 足す |
| 親の番と子の終了を記録し、Codex の子には最後の累計とモデル IDを入れる → conversation_events | ユースケース、ドメイン、インフラ | `src/runner/modules/conversation/usecase/runtime.ts`、`src/runner/modules/conversation/domain/event-mapping.ts`、`src/runner/modules/conversation/adapter/codex-mapping.ts`、`src/shared/events.ts` | 足す |
| Claude Code の子の終了時に履歴の読み出しを依頼し、再起動時に未確定の行を読み直す | ユースケース | `src/runner/modules/conversation/usecase/record-subagent-usage.ts` | 作る |
| 子の利用量の読み書きと、会話の記録と同時に行を作る処理 → subagent_usage, conversation_events | 共有、ドメイン、インフラ | `src/shared/db/schema.ts`、`src/shared/conversation/store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 1 回きりの呼び出しで接続先と `selectedModel` を渡し、実際のモデルとトークン数と終了理由を返す。偽物は終了理由を台本で指定でき、呼び出しを保留できる | ドメインとインフラ | `src/shared/agent-port.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts`、`src/runner/modules/conversation/adapter/agent-router.ts` | 足す |
| 偽物の 1 回きりの呼び出しの終了理由 (`finishReason`) と保留 (`hold`、`releaseCompletion`) | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| 改善案の AI のセッションの `open` (`readOnlyTools` と `roots`、`effort`、読み取り専用のツール、`init` の ID と実際のモデル、再開の失敗の見分け)。Claude Code は `allowDangerouslySkipPermissions: true` と、`roots` の外のパスを断る `PreToolUse` のフックを渡す。Codex は追加のディレクトリがあるときだけ `runtimeWorkspaceRoots` に `cwd` と追加のディレクトリを渡す | ドメインとインフラ | `src/shared/agent-port.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.ts`、`src/runner/modules/conversation/adapter/codex-app-server.ts` | 足す |
| 偽物のセッションの保留 (`hold`、`releaseCompletion`) と `resume` 失敗の台本 | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |
| アプリの AI 呼び出しの接続先と利用量の記録 (組み立てで選んだ `AgentPort` を包む) | ユースケース | `src/runner/modules/conversation/usecase/record-completion-usage.ts` | 足す |
| `completion_usage` への書き込みと、30 日より古い行の削除 → completion_usage | インフラ (ランナー) | `src/runner/modules/conversation/adapter/sqlite-completion-usage.ts` | 足す |
| 組み立てで選んだ `AgentPort` (実物か偽物) を記録の部品で包み、会話の題名にも包んだものを渡す。子の履歴を読む処理と時計を渡す | ランナーの入口 | `src/runner/app.ts` | 足す |
| 偽物の台本の `completions` の `usage` と `model`、子の履歴の応答、Codex の `tokens` | 共有のスキーマとインフラ | `src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts` | 足す |

## エッジケースの決定

1. **空・最小データ**: 最初の指示なしで会話を始めると、行だけを作り、記録は 0 件で `run_state` は `idle` にする。記録の無い会話の購読は、再送を 0 件にする。偽物の台本に合う規則も `fallback` も無いときは、`turn_end` (`success`) だけを流す
2. **上限・境界値**: ツールの結果は 64 KiB、差分は 5,000 行、ツールの入力は値ごとに 16 KiB までを保存する (`report_review_findings` の入力は切らずに全文を保存する)。`completion_usage` の行は 30 日まで残す。ツールの結果の画像は 1 枚 5 MB、1 件の結果に 20 枚までをデータベースに保存する。再送は 1 回の購読で 1,000 件まで、送り待ちは接続ごとに 8 MiB までとする。ソケットのパスは 103 バイトまでとする。一覧だけを取る呼び出しは 30 秒で打ち切る。バックグラウンドのタスクは、サブエージェントとワークフローなら最後の活動から 15 分で反応なしにする。そのほかの種類は、番の終わりと最後の活動の遅いほうから、番が動かないまま 30 分たつと反応なしにする。終わったタスクだけが残るときは、番が動かないまま 60 秒で数から外す。15 分ちょうどは生きているとみなす
3. **エラー時に利用者へ見えるもの**: ランナーにつながらないときは、操作の応答規則に従って画面にエラーのメッセージを出す。状態の合わない操作は 409 になる。AI の開始に失敗したとき (ログインの切れなど) は、`stopped` (`error`) にエラーの文を入れ、会話の末尾に止まった理由として出る
4. **並行操作・二重実行**: ランナーは会話ごとに操作を 1 列に並べて処理する。同じ会話で 10 分以内に届いた同じ `client_id` の送信は、1 回だけ届けるか預ける。2 つ目のランナーは起動を失敗させる。一覧だけを取る呼び出しの並行実行は「候補の一覧の取り方」に従う。マイグレーションは `db.lock` の排他のロックの中で当て、2 つ目のプロセスは当て済みの記録を見て何もしない。ランナーが前の番の `turn_end` を読む前に次の番の質問か許可の確認のコールバックが届くと、前の番の要求として受け付ける。前の番の終わりで `run_state` は `idle` に移るが、保留は残り、回答は AI に届く。ランナーの読み取りが、AI が次の番でツールを呼ぶまでの時間より遅れたときだけ起きる。そのあいだに開発者が普通に指示を送ると、会話は `idle` なので指示はすぐ届き、AI の応答の始まりで保留中の質問は回答済みになる。回答の操作は 409 になり、AI は止める操作まで答えを待つ。読み取りが遅れているあいだは、SDK が始めた番でサブエージェントが出した要求も、番が動いていないときの要求として断る
5. **再表示時の整合**: 画面はつなぎ直すと、`after` で続きの記録を受け取り、記録以外は API で読み直す。画面のサーバーが再起動したときも同じで、ランナーの AI は動き続ける。ランナーとのつながりが戻ったら、購読中の対象を SQLite から読み直して配信する
6. **表示の寿命**: AI の書きかけの発言は、会話の末尾に逐次出し、同じ発言の保存か番の終わりで消える。保存しないので、画面を開き直すと書きかけは出ず、保存した発言から表示する
7. **送る前のデータ**: 届く前の指示はランナーが SQLite に置き、ランナーの再起動でも消えない。番が正常に終わるまで届けない。待ちの消えた質問への回答は、送る前の回答のまま残り、開発者が送ると指示の文として届く。回答以外の指示を届けて AI が次の応答を始めると、その質問は回答済みになり、送る前の回答は消える
8. **状態の移り変わり**: 「会話の状態の移り変わり」と「番の終わりの理由」の表のとおりにする。再起動のときは「ランナーの再起動」の表のとおりにする。SDK がタスクの終わりで始めた番では、AI が質問か許可の確認を出すまで `run_state` を変えず、`idle` のままにする。この番のあいだも、終わったタスクを数え続けるので、作業の無い会話とは区別できる (「バックグラウンドのタスクの数」)。`idle` のあいだに開発者が送った指示は、`idle` の会話への指示として、預けずに届ける。質問か許可の確認を受け付けたあとは、ランナーが指示を送った番と同じに移り、送った指示は預ける (「質問と許可の確認を受け付ける番」)
9. **自動で進むこと**: 番の終わりに届く前の指示を届ける。利用枠切れは戻る時刻の 1 分後か 15 分ごとに再開する。ランナーは 60 秒ごとと起動時に PR を読み直す (`features/conversation-stage.md`「PR の確認」)。画面のサーバーはランナーへ 1 秒ごとにつなぎ直す。画面は `/ws` へ 0.5〜8 秒の間隔でつなぎ直す。開発者が書いた文を自動で送ることはしない
10. **端末と画面をまたぐこと**: 同じ会話を購読するすべてのタブとすべての端末に、同じ記録を配信する。「いま見ているもの」は、ページが見えているタブがいずれかの分割ウィンドウか右のウィンドウに出している対象だけから決める
11. **並びと数え方**: 記録は SDK から届いた順に保存し、`seq` は会話ごとに 1 から振る。質問と許可の確認は、受け付けた時点で保存するので、同じ番の直前の発言より先に並ぶことがある。`created_at` と `last_activity_at` はランナーの時計で付ける。1 通にまとめる届く前の指示は `position` の順に並べる。バックグラウンドのタスクは、親の無いタスクだけを 1 つずつ数え、サブエージェントの中で起動したタスクは数えない。15 分の待ちは、そのタスクの最後の活動の時刻から数える。30 分の待ちは、タスクごとに、番が動いていない状態になった時刻とそのタスクの最後の活動の時刻の遅いほうから数える。60 秒の待ちは、番が動いていない状態になった時刻から数える。それより後に、生きているタスクが無くなったときと、タスクが集合から外れて終わったタスクに加わったときは、その時刻から数え直す。待っている内訳のタスクは起動の時刻の順に並べる
12. **既存への波及**: 題名、タスクの分類、定期レポート、教訓、ハーネスの差分の検査に同じ `complete` の契約を使う。改善案の AI のセッションは `open` の契約を使う。偽物の応答は「偽物 (`ScriptedAgent`)」に従う。接続先やモデル、`subagent_ended` の `tokens` が無い保存済みの記録も読み取る。会話の配信、利用量とステータスの応答、ログ、偽物の台本には料金を含めない。Claude Code の実行には、既存の会話を再開するときもサブエージェントの起動を裏で動かすフックを渡す。この決まりを入れる前の会話の記録にある前景の回は、画面がこれまでどおり表示する (`features/subagent.md`「この機能の前提」)。 既読の位置の保存の知らせを変えるので、`src/server/ws-hub.test.ts` の `run_state` が `working` の会話で `conversationRead` が `inbox` の `changed` を配ることを確かめるテストを配らない形に直す。`src/server/modules/recap/adapter/http.test.ts` の 4 回の POST ですべて `changed` が呼ばれることを確かめるテストを、既読が進んだときだけ呼ばれる形に直す。スレッドの既読で `conversation:<親>` の `changed` (`parts` に `threads`) が届くテストは今のまま通す
- 改善案の AI のセッションの Port の契約を変える。`init` を待ってから発言を送る形から、セッションを開いてすぐに最初の発言を送り、最初の `init` をターンの中で処理する形にする。設計書では本書「Agent SDK を包む Port」の改善案の AI のセッションの節と外部の契約、`docs/design/DESIGN.md`「既知の制約」を変える。`features/improvements.md`「特性と検証」「テスト方針」「実装の配置」と `docs/design/USECASES.md` の UC-017 の受け入れ基準も変える。コードでは `src/runner/modules/flow/usecase/improvement-session.ts` の `openSession`・`sendTurn`・`run` を直し、単体テスト `src/runner/modules/flow/usecase/improvement-session.test.ts` を足す。共有のテストの偽物 (`src/test/session-mock.ts`・`src/runner/modules/conversation/adapter/scripted-agent.ts`) と本書「偽物 (`ScriptedAgent`)」の記述は、実物の CLI と違って開いた直後に `init` を出すままにする (別 issue)。Claude Code のアダプターの停止のテスト (`src/runner/modules/conversation/adapter/claude-agent-sdk.test.ts`) は、`task_started` の ID に `stopTask` を呼ぶことを期待しているので、集合のタスクにだけ呼ぶことに合わせる。

- 通知の再計算を省く `parts` (`queue`・`stock`・`draft`・`status_line`・`title`・`workspace`) でも、`conversation:<id>` の `changed` と `inbox` の `changed` は今までどおり出す。画面のサーバーが `conversation_parts` として出すもの (下書きの保存、届く前の指示の編集と取り消し、ストックの変更、空の `parts` の知らせ) にも表を当てはめる。worktree の準備の状態を変えた処理は `conversation_parts` (`workspace`) に加えて自分で `inbox` の `changed` を出すので、通知の再計算はそちらで行う。題名を変えたときの `inbox` の `changed` を確かめるテスト (`src/server/modules/conversation/adapter/title.test.ts`) と、`draft` の `parts` を 2 回送っても通知が 1 回のままであることを確かめるテスト (`src/server/modules/inbox/adapter/notifications.test.ts`) は、今までの期待のまま通る

## テスト方針

| 確かめること (タスク説明から起こした) | レベル |
| --- | --- |
| 作業場所を替えた会話で、現在の場所には子の発言が無いか一部だけのとき、元の場所にある同じセッション・子・発言の履歴から 1 回だけ数える | 結合 |
| 金額が入った過去の番と単発の呼び出し、ステータスを読み、利用量とステータスの API、会話の取得と再配信に金額を出さない。トークン数は残り、新しい番と単発の呼び出しには金額を保存しない | 結合 |
| Claude Code の子の終了直後は履歴に最後の発言が無く、親の番の終了後にそろうと、内訳は子の終了時刻で 1 回だけ集計される。終了の記録と画面の報告は 1 件のままである | 結合 |
| 同じ子の続きの依頼が始まってから前の回の履歴を読み直しても、発言の ID ごとに該当する回の確定した値だけをモデル別に加える | 単体 |
| 未確定の回を残して再起動したときは、元のセッションと作業場所で履歴を読み直す。期限の最後まで履歴がそろわない回は未集計のままにする | 結合 |
| アプリの AI 呼び出しが成功すると `completion_usage` に 1 行が書かれ、失敗すると書かれない。書くときに 30 日より古い行が消える | 結合 |
| Claude Code と Codex の単発の呼び出しは、応答のトークン数と実際に使ったモデルを返す。モデルを特定できなければ null を返す | 単体 |
| 主の会話で複数のモデルを使ったとき、発言の 4 区分ごとの合計が番の値と一致すれば内訳を返す。一致しなければ番の総量をモデル不明として返す | 単体 |
| Codex のサブエージェントのスレッドのトークン数の知らせを 2 回受けた後に、そのサブエージェントの終わりを写すと、後の知らせの `total` が `subagent_ended` の `tokens` に入る | 単体 |
| Claude Code の接続先やモデルだけを替えると、切り替え前の発言の取り消しは 409 になる。切り替え後の最初の発言は、取り消し条件を満たせば同じセッションで元の位置に戻る | 結合 |
| Claude Code の実行に渡す PreToolUse フックは、`run_in_background` が `true` でない `Agent`・`Task` の入力 (偽か省略) を `run_in_background: true` に書き換えてほかの項目を保ち、`agent_id` がある入力も同じに書き換え、返すものに `permissionDecision` を付けない。`tool_input` がオブジェクトでない入力と `true` の入力と `remote` の起動とほかのツールの入力は変えない | 単体 |
| SDK の発言・ツールの実行・ツールの結果・Edit と Write の差分・番の終わりの見本を写すと、決めた種類と形の出力になり、知らない種類は読み飛ばされる | 単体 |
| SDK の `background_tasks_changed` の見本を写すと、集合の全体と、各タスクの `task_type`・`subagent_type`・`parent_task_id`・`ambient` が出力に入る。`task_started` は集合の出力を出さず、`tool_use_id` を持つ | 単体 |
| SDK の `task_progress`・`task_updated`・`tool_progress` の見本を写すと、タスクの ID か親のツールの実行の ID を持つ活動の出力になる。タスクの ID も親のツールの実行の ID も無い `tool_progress` は活動の出力にならない | 単体 |
| 利用枠の知らせが「上限に達した」で、超過分の利用が許されていないとき、番の終わりは利用枠切れと判定され、戻る時刻が入る。超過分が許されているときと、クレジットの購入が要るときは利用枠切れにならない | 単体 |
| 出力を記録に写すと、記録の追加と会話の状態・最後の番号の更新が 1 つのトランザクションで行われ、状態が表のとおりに移る | 結合 |
| worktree の片付けが共有排他を持つ間に AI が発言すると、その発言は排他が解けてから記録される | 結合 |
| 出力の読み取りの失敗で `stopped` を記録できないときも、ランナーは動き続け、記録できなかったことがログに残る | 結合 |
| 大きなツールの結果と差分を保存すると、上限で切られ、切ったことと元の大きさが記録に残る | 単体 |
| 画面のサーバーから指示を送ると、ランナーが記録を保存して知らせ、その会話を購読している接続に記録が届く | 結合 |
| 作業中の会話にツールの実行や AI の本文が保存されても、会話の状態が変わらなければ、一覧の購読に変化の知らせは届かない。会話の状態が変わる記録や質問が保存されると、すぐ届く | 結合 |
| 作業中に指示を送ると預けられ、番が正常に終わると書いた順に 1 通で届く。止めて終わったときは届かずに残る | 結合 |
| 作業中に割り込みで送ると、AI が止まり、届く前の指示のあとに新しい指示を付けた 1 通が届き、止まった理由の記録は書かれない | 結合 |
| 同じ送信の番号で 10 分以内に 2 回送っても、指示は 1 回だけ届くか預けられ、2 回目には 1 回目の結果が返る。預けた指示が届いたあとでも同じになる | 結合 |
| 選択式の質問が出ると会話は回答待ちになり、回答を送ると質問ごとの回答をまとめた形で AI に渡って続きが動く | 結合 |
| 許可の確認に許可か拒否で答えると、AI はその答えで続ける | 結合 |
| 分岐すると、新しい会話の行が元の会話を親として先に作られ、最初の指示がその会話に届く | 結合 |
| ランナーが止まっているときに画面のサーバーへ操作を送ると、503 と runner_unavailable が返る | 結合 |
| ランナーの操作の途中で予期しない失敗が起きると、500 と internal が返り、`message` は「操作に失敗しました。もう一度操作してください。」になり、ログに原因が残る。改善案のコメントの保存や返信の保存が失敗したときも同じ文になる | 結合 |
| 購読を最後の番号つきでつなぎ直すと、その後の記録だけが順に届き、1,000 件を超えるときは読み直しの合図が届く | 結合 |
| 画面のサーバーを作り直しても、ランナーの作業は続き、つなぎ直した画面に途中の記録が届く | 結合 |
| ランナーが再起動すると、作業中・回答待ち・許可待ちだった会話は、前の状態を記録に残して止まった扱いになり、指示が届くまで動かない | 結合 |
| AI がバックグラウンドのタスクを起動したまま番を終えると、会話にタスクの数が残る。タスクが終わって SDK が始めた番が終わると 0 になる。SDK が活動でないとするタスクは数えない | 結合 |
| タスクの終わりで SDK が始めた番の始まりの番号は、番の始まりを知った時点の最後の記録の番号になる。その番の途中で指示を届けると、指示の記録の番号に替わる。番が終わると番号を持たない | 結合 |
| タスクの終わりで SDK が始めた番から選択式の質問を出すと、質問が記録されて会話が回答待ちになり、回答を送ると AI に届いて続きが動き、番が終わると `idle` に戻る | 結合 |
| タスクの終わりで SDK が始めた番で許可の確認が要るツールを呼ぶと、会話が許可待ちになり、許可か拒否で答えると AI はその答えで続ける | 結合 |
| タスクの終わりで SDK が始めた番の回答待ちか許可待ちのあいだに止めると、質問か許可の確認は「開発者が割り込んだ」で取り下げられ、AI が止まって `stopped` (`user`) が記録される | 結合 |
| タスクの終わりで SDK が始めた番の回答待ちのあいだに普通に送った指示は預けられ、回答してその番が正常に終わると届く | 結合 |
| タスクの終わりで SDK が始めた番の回答待ちのあいだに割り込みで送ると、質問が取り下げられて AI が止まり、新しい指示が届く | 結合 |
| 失敗で止まった開発者の会話でも、タスクの終わりで SDK が始めた番から選択式の質問を出すと、会話が回答待ちになり、回答が AI に届く | 結合 |
| 番が動いていないときにサブエージェントの許可の確認が届くと、記録されずに「この番は終了しました。」の拒否が返る | 結合 |
| 番の始まりを読む前に会話の AI の質問が届くと、番の始まりを読むまで記録されず、読むと回答待ちになる。読む前に出力の流れが終わると断られる。読む前にランナーが指示を届けると、指示を送った番の質問として受け付けられる | 結合 |
| SDK の `canUseTool` に `agentID` があると、質問と許可の確認の要求の `fromSubagent` が真になる | 単体 |
| 終わったタスクだけが残り、番が動かないまま 60 秒たつと、タスクの数が 0 になり、合図と `conversation_parts` (`background_tasks`) の知らせが出る | 結合 |
| 裏のコマンドか Monitor だけが残り、番が動かないまま 30 分たつと、タスクの数が 0 になり、内訳ではそのタスクが反応なしになる。そのあと番が動いて終わっても、数は 0 のままである | 結合 |
| 裏で動くサブエージェントは、番が動かないまま 30 分を超えても、15 分以内に活動が届き続ければ数に残る。活動が 15 分を超えて途絶えると数から外れて反応なしになり、活動が戻ると数に戻る。続きを頼んだ回の出力も、最初の起動のツールの実行から引いて活動になる | 結合 |
| サブエージェントの中で裏へ移したコマンドは数にも内訳にも入らず、その活動は親のサブエージェントの活動になる | 結合 |
| 待っている内訳には、親の無いタスクの種類・生きているか・起動の時刻・最後の活動の時刻が入る。最後の活動の時刻は、前に書いた値から 60 秒以上進んだときだけ書き直され、そのたびに知らせが出る | 結合 |
| SDK の `background_tasks_changed` を受けるたびと、タスクが反応なしになるか戻るたびに、受けた集合と判定の結果が記録 `background_tasks` に残る | 結合 |
| タスクの数え方の関数に、集合・活動・番の始まりと終わり・時計の進みを任意の順で渡しても、数は親の無い生きているタスクと終わったタスクの和になり、最後の活動から 15 分以内のサブエージェントは生きているに入る | 単体 |
| ランナーの終了の合図で実行を閉じても、バックグラウンドのタスクの数は変わらず、次の起動でその会話が止まった扱いになる | 結合 |
| バックグラウンドのタスクが残る `idle` の会話は、ランナーが再起動すると、残っていた数を記録に残して止まった扱いになる。再開すると、タスクが止まったことを伝える文が足されて届く。Claude Code の会話ではサブエージェントを `SendMessage` で続けられることも伝え、Codex の会話では伝えない | 結合 |
| ランナーの再起動のあとに再開した番は、SDK が指示より先に流す空の番の終わりでは終わらず、AI が指示を処理しているあいだ作業中のまま続く | 結合 |
| 偽物の台本の `background` の段でタスクが始まり、`finishBackground` でタスクが終わって、指示を受けずに `after_background` の段が流れる | 単体 |
| バックグラウンドのコマンドが終わると、集合から外れたあとに届いた終わりの知らせからも `background_command_ended` が書かれ、`background_tasks` の記録に起動の `tool_use_id` が入る | 結合 |
| SDK の `task_started` (`local_agent`) と `task_notification` の見本を写すと、サブエージェントの始まり (`is_backgrounded` と `tool_use_id` を含む) と終わりの出力になる。`local_bash` の `task_started` は始まりの出力にならない | 単体 |
| サブエージェントのツールの結果と差分を記録すると `parent_tool_use_id` が入り、会話の AI のツールの結果と差分には入らない | 単体 |
| サブエージェントを起動して終わり、`SendMessage` で続きを頼むと、続きの回の始まりと終わりの記録も、最初の起動の `tool_use_id` に結びつく。ランナーを作り直したあとの続きの回でも同じになる | 結合 |
| サブエージェントの始まりを書いていないタスクの `task_notification` を受けても、終わりの記録は書かれない | 結合 |
| 会話の AI が書いている途中にサブエージェントの発言が届いても、書きかけの表示は消えない | 単体 |
| タスクも止まる `stopped` には、バックグラウンドのタスクが 0 でも `tasks_stopped` が入り、開発者が始めた会話の失敗と利用枠切れの `stopped` には入らない。割り込みのあとに次の指示を受理できなかった `stopped` には入り、割り込み自体が失敗した `stopped` には入らない | 結合 |
| Claude Code の停止は `Query.interrupt()` を呼び、最後に受けた `background_tasks_changed` の集合のタスクに `stopTask` を呼ぶ。`task_started` だけの前景のタスクには `stopTask` を呼ばない | 単体 |
| Claude Code の停止で `stopTask` が失敗しても、止める操作は成功し、失敗がログに残る | 単体 |
| Claude Code の停止で `Query.interrupt()` が失敗すると、止める操作は失敗する | 単体 |
| 作業中の会話があるランナーに終了の合図を送ると、届いた出力を保存して 20 秒以内に終わり、次の起動でその会話が止まった扱いになる | 結合 |
| 停止か再起動で待ちの消えた質問に回答を送ると、回答が指示の文として届く | 結合 |
| 利用枠切れで止まった会話は、時計を戻る時刻の 1 分後まで進めると再開し、時刻が無いときは 15 分ごとに再開を試みる | 結合 |
| 利用枠切れで止まった会話の実行を手放すと、時計を戻る時刻まで進めても再開しない | 結合 |
| 利用枠の知らせを受けると、`settings` の `usage.rate_limit` が最後の知らせの形で書かれる | 結合 |
| ランナーの起動時に、記録した子プロセスが生きていれば止められ、ファイルが空になる | 結合 |
| ソケットに別のランナーが待ち受けているときにランナーを起動すると、起動が失敗する | 結合 |
| 2 つのプロセスが同時に起動しても、マイグレーションは 1 回だけ当たる | 結合 |
| マイグレーションを当て終えたランナーが動いているあいだも、画面のサーバーはロックを待たずに起動できる | 結合 |
| 偽物は、台本の規則に合う指示に台本の出力を流し、止めるまで作業中のままでいられ、1 回きりの呼び出しには台本の文字を返す | 単体 |
| 実行も覚えた一覧も無い会話で候補の一覧を問い合わせると、空の一覧と読み込み中が返る。続けて同じ組の別の会話で問い合わせても、一覧だけを取る呼び出しは 1 回だけ始まる。取れた後の問い合わせには、台本の一覧が先頭の `/` の無い名前のまま返る | 結合 |
| 一覧だけを取る呼び出しが失敗すると、次の問い合わせに 500 `commands_failed` が 1 回だけ返り、その次の問い合わせで取り直しが始まる | 結合 |
| SDK の実物の一覧だけを取る呼び出しは、`query` の `cwd` に渡された作業ディレクトリを入れ、`supportedCommands()` の結果を名前と説明の一覧で返し、結果が返ったときも 30 秒で返らないときも `close()` を呼ぶ (SDK の `query` を偽物に差し替える) | 単体 |
| 偽物の台本で名前が mcp__mantra__ で始まるツールを呼ぶと、登録した処理が呼ばれ、その戻り値がツールの結果になる | 結合 |
| 偽物の台本の shell の段は、会話の作業ディレクトリでコマンドを実際に実行し、出力と終了コードをツールの結果に写す | 結合 |
| 偽物の台本の shell の段は、テストが登録したコマンドでは登録した処理を呼んでその戻り値をツールの結果にし、登録の無いコマンドではツールの結果を失敗にする | 単体 |
| 本番のコードが外界を呼ぶ形のうち E2E が通らないもの (「外界を使うテスト」の「実物で残すテスト」) は、外界の実物でアダプタが組み立てた呼び出しが受け付けられ、返った結果を読んだ値が期待どおりになる | 結合 |
| 計画・相談・報告を保存してからタイムラインの更新を知らせ、購読の開始と再接続で保存済みの計画と報告を読める | 結合 |
| git の Port の偽物は、画面のサーバーの Port で作った worktree とコミットをランナーの Port から読め、worktree を作ると消すまでそのディレクトリがあり、台本に無い呼び出しを受けると失敗する | 単体 |
| git の実行器の偽物は、合う応答を上から順に 1 回ずつ返し、応答の前後の処理を呼び、合う応答が無ければ失敗する | 単体 |
| gh の偽物は、引数が台本に合う最初の応答を返し、合わなければ fallback を返し、受けた引数を覚える | 単体 |
| 本番の起動で AI か gh の偽物が指定されていると、そのプロセスの起動が失敗する | 単体 |
| ランナーへの操作をログに出しても、指示の本文はログに出ない | 単体 |
| 見ているページの接続がいずれかの分割ウィンドウか右のウィンドウに出している会話は「いま見ているもの」になり、ページが隠れると外れる。ファイルの表示のためだけに購読している会話は入らない | 単体 |

- タスクの数え方の行は、`src/runner/modules/conversation/domain/background-tasks.prop.test.ts` の property テストで確かめる。正の性質は次の 2 つである。いまの集合にあり、`ambient` が偽で、親が無く、停止で止めていないサブエージェントは、最後の活動から 15 分以内なら数に入る。集合から外れたタスクは、同じ ID で入り直さず、停止も実行を閉じることも無く、番が動かない状態が 60 秒続かない限り、外れたより後に始まった番が終わるまで数に入る
- 通知の再計算の有無は、`WsHub` と本物の SQLite で、`parts` ごとに通知の記録 (`notifications`) と照合用の記録 (`settings`) が変わるかを確かめる。通知に関係しない `parts` では通知の記録と取り下げが変わらない。`threads` では閉じたスレッドの通知が取り下げられ、`background_tasks` では作業中から指示待ちに変わった通知が出る。性能の検証は、本番のデータベースの複製を環境変数 `MANTRA_STORAGE_COPY` で渡したときだけ流す。複製は `sqlite3 ~/.local/share/mantra/mantra.db ".backup <複製のパス>"` で作り、本番のデータとサーバーには書かない。変更前のコミットの worktree に計測のテストを写して流す

- 既読の位置を進めたときの `inbox` の `changed` を `WsHub` と本物の SQLite で確かめる。一覧の行の区分が `working` のときは配らず、`working` でないときは 1 件配る。どちらのときも通知の再計算の口を呼ばない。位置だけの保存では何も配らない。スレッドの既読が進んだときは親の会話について配る
- 性能の検証は、本番のデータベースの複製を環境変数 `MANTRA_STORAGE_COPY` で渡したときだけ流す。複製は `sqlite3 ~/.local/share/mantra/mantra.db ".backup <複製のパス>"` で作り、本番のデータとサーバーには書かない。変更前のコミットの worktree に計測のテストを写して流す
