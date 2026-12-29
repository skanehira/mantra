# データの容量を抑える

- 種別: 機能設計書
- 対象 UC: UC-015 (docs/design/USECASES.md)

## 何を作るか

保存するデータの量を抑え、アプリを長く使えるようにする機能である。会話の記録を縮め、バックアップの重複をなくして残す日数を変えられるようにし、改善案の流れで使い終わった完了の会話を自動で削除する。

**使う人**: 開発者 (1 人)。バックアップと削除はアプリが自動で行い、残す日数は PC の設定画面で変える。

**流れ**:

1. アプリを起動すると、旧い形で保存した会話の記録が自動で縮む
2. アプリは毎日 03:00 に、データベースを小さなチャンクに分けて重複を除いたバックアップをとり、既定で 3 日分を残す
3. 開発者は設定画面の「バックアップ」の「保存する日数」で、残す日数を 1〜365 日の整数に変えられる
4. アプリは毎日 03:30 に、改善案の流れで使い終わった完了の会話を削除し、データベースの空き領域を片付ける
5. 結果の本文やツールの実行の行は、今までどおり会話で読める

**主な決まり**:

- ツールの結果の本文は圧縮して保存し、画面へ返すときは展開する。結果の行数は保存するときに数える
- ツールの実行の入力は、画面と機能が読む項目だけを保存する。Bash はコマンドの 1 行目と説明 (あらかじめ裏で動かすと指定したときは全文)、Edit と Write はファイルのパスだけを残す
- バックアップは同じ内容のチャンクを 1 回だけ保存し、残す日数は設定で変えられる。旧い形式のバックアップも一覧と復元で扱える
- 改善案の流れで使い終わった完了の会話だけを自動で削除し、取り下げの会話と完了していない会話は消さない
- 自動で削除しても、その会話から拾った候補と教訓は台帳に残る

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 会話の記録の保存形式 | 契約 | 状態機械: 保存する形と読み書きの約束だけで、移り変わる状態を持たない |
| 起動時の記録の圧縮 | シーケンス | 状態機械: 起動のたびに同じ手順を進めるだけで、状態を 2 つ以上持たない |
| バックアップの保存形式と保持 | 契約 | 状態機械: チャンクと索引の形を定めるだけで、状態を持たない。正本は `features/operations.md`「バックアップ」 |
| 過去の会話の削除の対象 | デシジョンテーブル | 状態機械: 完了しているか・抽出が済んだか・候補が消費済みかの組み合わせで決まり、移り変わる状態を持たない |
| 過去の会話の削除の処理 | シーケンス | 状態機械: 対象を読む・消す・空き領域を片付けるの一本道で、状態を 2 つ以上持たない |
| 保存する日数の設定 | 契約 | 状態機械: 保存する値と応答の形だけを定める |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 性能 | ハーネス `performance.md`「よくある手段と考慮すべきこと」「検証の手順」 | 会話を開く一覧の読み込みと結果を開く操作を、圧縮の前より遅くしない | 保存時に行数を数える, 結果の本文は展開時だけ圧縮を解く, ツールの実行の入力を縮める | 圧縮と展開の CPU、一覧に本文を載せない、読み込みの回数 | 条件: 実データの写し (会話 1046 件、イベント 683,743 件) と、写しの中でツール結果の本文が最も多い会話 1 件、本番に近いビルド。手順: 変更の前の main のコミット (`8992075b`) を `git worktree add --detach <一時パス> 8992075b` で取り出し、そのディレクトリで `vp install` と `vp build` を流す。環境変数 `MANTRA_STORAGE_COPY` に写しの DB のパス、`MANTRA_STORAGE_BASELINE_DIR` に変更の前の worktree のパスを渡し、`CI=1 vp test --run src/server/modules/conversation/adapter/storage-performance.integration.test.ts` を流す。テストは変更後 (`dist/server/main.js`) と変更前 (`$MANTRA_STORAGE_BASELINE_DIR/dist/server/main.js`) のビルド済みのサーバーをそれぞれ別の一時ディレクトリで起動し、写しの DB を複製して使う。`GET /api/conversations/:id/events` と `GET /api/conversations/:id/events/:seq/content` をウォームアップ 1 回のあと 5 回呼び、中央値と 95%tile を出す。合格: イベントの一覧の中央値が変更の前の 1.2 倍以内、本文取得の中央値が 100ms 以内 |
| データ量・境界 | 未整備 (一般の手順で書く) | 保存するデータが増え続けても SSD を圧迫しない | zstd 圧縮, ツールの実行の入力の縮小, バックアップのチャンクの重複解消, 保持日数 3 日, 使い終わった完了の会話の削除, 閉じた会話の完了への移行, `incremental_vacuum` | 圧縮率と展開コスト、重複解消の粒度、削除で失うものと残す写し、移行の再開、取り下げの会話を残すこと | 条件: 現行の実データの写し (会話 674 件のうち閉じた会話 270 件・196MB を含む 2.3GB) を一時ディレクトリに置く。手順: 環境変数 `MANTRA_STORAGE_COPY` に写しの DB のパスを渡し、`CI=1 vp test --run src/runner/modules/conversation/adapter/storage-verification.integration.test.ts` を流す。テストは一時ディレクトリに写しを置き、移行・ランナーの起動時の圧縮・日ごとの削除・3 日分のバックアップを実行し、`stat` でファイルの大きさを測る。合格: 閉じたチャットがすべて工程 `done` か `design_completed` になり `closed_at` が空、DB のファイルが 1.2GB 以下、3 日分のバックアップの重複を除いたチャンクが 1GB 以下、削除の対象に当たる会話がすべて消え、取り下げの会話は残る |
| 同時実行・二重実行 | `concurrency.md`「いつ選ぶか」「よくある手段と考慮すべきこと」「検証の手順」 | 起動時の圧縮や毎日の削除・バックアップが、動いている画面のサーバーや会話の記録の書き込みと壊し合わない | 起動時に 1 回だけ縮める印, 500 件の組ごとのトランザクション, ランナーのバックアップと削除を順に行う, バックアップと片付けの排他 (backups.lock と backups.lock.guard) | 排他のロックの取る順と待ちの上限 (書き出し 60 秒、設定保存後の片付け 10 秒)、プロセスの外に残ったロックの後始末 (死んだ PID の確認と削除)、途中で止まったときの再開、圧縮中の書き込み、バックアップ中の設定の保存 | 条件: テスト用の SQLite と一時ディレクトリ。手順: `CI=1 vp test --run src/runner/modules/conversation/adapter/storage-verification.integration.test.ts` を流す。テストは、圧縮を途中で止めて再開する場合、削除とバックアップを続けて 2 回動かす場合、バックアップ中に設定を保存する場合を確かめる。あわせて `CI=1 vp test --run src/shared/settings/backup-store.test.ts src/shared/db/startup.test.ts` を流し、ロックは同じものを 2 つが同時に取らず、落ちたプロセスのあとに取れることを確かめる。合格: どれも記録が欠けず、2 回目は同じ結果になり、壊れたバックアップを残さない |
| 外部依存・障害 | 未整備 (一般の手順で書く) | バックアップが壊れていても元のデータベースを壊さず、失敗の理由が分かる | チャンクの SHA-256 の確認, SQLite の `integrity_check`, 一時ファイルからの名前の付け替え | チャンクの欠けと壊れ、容量不足、途中の終了 | 条件: 一時ディレクトリのテスト用の写し。手順: `CI=1 vp test --run src/runner/modules/conversation/adapter/storage-verification.integration.test.ts` と `CI=1 vp test --run src/server/modules/settings/adapter/restore.integration.test.ts` を流す。チャンクを 1 つ消す・壊す・途中のファイルを残す場合を確かめる。合格: 復元が失敗し、`last_restore` 以外は元のデータベースと設定が変わらず、`last_restore` に理由が記録される |

当てはまらないと確認した特性:
- セキュリティ: 外部からの入力や公開する API を増やさない。バックアップと設定は今までどおり接続範囲内の開発者だけが使う
- アクセシビリティ: 設定の数値の欄は既存の数値の欄の部品を使い、読み上げの名前とキー操作の規則を変えない

## 入出力と振る舞い

### この機能の前提

- 会話の記録の種類と形は `features/runtime.md`「会話の記録の種類」、列の定義は DESIGN.md「データスキーマ」参照
- バックアップの時刻、保存形式、残す日数、復元の手順は `features/operations.md`「バックアップ」「復元」参照
- 教訓の抽出と改善案の状態は `features/lessons.md`「拾う会話の選び方」、`features/improvements.md` 参照
- 設定の画面と API は `features/operations.md`「設定の画面」「PUT `/api/settings/backup`」参照

### 会話の記録の保存形式

`tool_result` の本文は、zstd (水準 3) で圧縮して `conversation_events.content_z` に保存する。`payload` には本文を入れず、改行コードを `\n` にそろえたあとの空の行や空白だけの行を除いた行数 (`lines`) を保存する。本文の形は `features/runtime.md`「会話の記録の種類」が正本である。

`tool_use` の `input` は、画面と機能が読む項目だけを保存する。ランナーは記録を作るときに `tool_use` の `input` の文字列を 16 KiB、`tool_result` の本文を 64 KiB まで切り、保存するときに `event-storage.ts` と `tool-input.ts` で縮める。例外として `report_review_findings` の入力は切らず、全文を残す。

| ツール | 残す項目 |
| --- | --- |
| `Bash` | `command` の 1 行目と `description`。`run_in_background` が真のときは `command` の全文と `run_in_background` |
| `Edit`、`Write` | `file_path` だけ |
| 上以外 | 入力をそのまま |

- 旧い形の記録は、読むときに本文を `content_z` から読むか `payload` の `content` から読むかを選ぶ。`lines` が無い記録は、本文から数える
- 結果の本文の API は、`content_z` があれば展開して返し、無ければ `payload` の `content` を返す
- 教訓の抽出は、失敗した `tool_result` の本文だけを `content_z` から展開して読む

### 起動時の記録の圧縮

ランナーは起動のときに、次の順で旧い記録を縮める。

1. `settings` の `conversation_events_storage_compacted` に印があれば、何もしない
2. `tool_result` のうち `content_z` が空で `payload` に本文がある記録を、会話と通し番号の順に 500 件ずつ取り、本文を圧縮して `content_z` に入れ、`payload` から本文を消して `lines` を入れる
3. `tool_use` の記録を `rowid` の順に 500 件ずつ取り、`input` を表示に要る項目だけに縮める
4. すべて終えたら印を書く

- 500 件の組ごとに 1 つのトランザクションで更新する。途中で止まっても、次の起動で残りから続ける
- 圧縮に失敗したときは、理由をログに出し、印を書かずにランナーの起動を失敗させる

### 過去の会話の削除の対象

| 完了している | 教訓の抽出が済んでいる | 候補がすべて消費済み | 結果 |
| --- | --- | --- | --- |
| いいえ (取り下げの会話と完了していない会話を含む) | どれでも | どれでも | 消さない: 取り下げの会話と完了していない会話は残す |
| はい | いいえ | どれでも | 消さない: 教訓を拾う前の会話は残す |
| はい | はい | いいえ | 消さない: 改善案がまだ作られていない教訓がある |
| はい | はい | はい | 消す |

- 完了しているとは、チャットでは会話の工程が `done` か `design_completed` であること (open の PR が無く、PR の優先の決め方で完了になっている。取り下げ (`withdrawn`) は含まない)、スレッドでは自分の `closed_at` か親の会話が完了していることである
- 教訓の抽出が済んでいるとは、記録が無い会話か、`lesson_scans.through_seq` が `last_seq` 以上であることである
- 候補が消費済みとは、候補がすべて捨てられているか、候補の教訓 (まとめ先を含む) の状態が `features/lessons.md`「教訓の状態と、改善案の対象」で求めた `applied` か `dismissed` になっていることである。`applied_at` と `dismissed_at` の列の有無では判定しない。`applied_at` があっても新しい根拠で再発した教訓と、却下のあとに根拠がそろった教訓は、改善案の対象に戻るためである
- 会話とスレッドはまとめて扱う。親の会話は、親とすべてのスレッドが消せるなら、スレッドとまとめて消す。そうでないときは、自分で終えて消費済みになったスレッドだけを消す
- 取り下げの会話と、完了していない会話は消さない。取り下げの会話は手動で削除する (`features/conversation-lifecycle.md`「削除」)
- 状態は `src/shared/lessons/status.ts` の `lessonStatus` で求め、`merged` のときは `merged_into` をたどる
- 改善案の対象にならない教訓は、状態が `applied` か `dismissed` になっていなければ消費済みにならない。たとえば `target` が `none` の教訓と、解除したプロジェクトの未反映の教訓は、その会話の自動の削除を止める。解除する前に `applied` か `dismissed` になった教訓は、解除したあとも消費済みである
- 削除の手順、空き領域の片付け、ログは `features/operations.md`「データの削除」に従う
- 改善案の画面に出すまだ消費していない会話の数も、この節の「完了している」「教訓の抽出が済んでいる」「候補がすべて消費済み」の判定を使う (`features/improvements.md`「まだ消費していない会話の数」)

### 過去の会話の削除の処理

ランナーは毎日 03:30 に、削除の対象の会話を読む。対象があれば、削除の直前に完了のままで消費済みかを読み直す (応答に戻された会話と取り下げの会話は消さない)。消す会話の通知の ID を先に読み、1 つのトランザクションで会話の行と関連する行を消す。ほかの会話から参照されなくなった画像の実体も同じトランザクションで消す。トランザクションを確定したらすぐに `conversations_deleted` の知らせを出し、消した会話の ID を定期タスクの列に渡して紐付けを解除し (`features/scheduled-tasks.md`「会話の削除による紐付けの解除」)、そのあと空き領域を片付ける。片付けに失敗しても知らせはもう出ており、理由をログに出して次の 03:30 まで取り直さない。会話を消すトランザクションに失敗したときは知らせを出さず、理由をログに出して次の 03:30 まで取り直さない。

- 削除の手順、消す行と残すもの、空き領域の片付けは `features/operations.md`「データの削除」参照
- 会話の候補と教訓は消さない。再発の判定と `GET /api/lessons` は候補の写しを使う
- worktree とブランチは消さない

### 保存する日数の設定

設定画面の「バックアップ」の「保存する日数」は、1〜365 の整数を保存する。既定は 3 日である。保存すると、古い日ごとのバックアップと、参照されなくなったチャンクをすぐに片付ける。形とエラーは `features/operations.md`「PUT `/api/settings/backup`」参照。

- バックアップの書き出しとチャンクの片付けは、状態のディレクトリの `backups.lock` の排他のロックで直列にする。書き出し中のチャンクを片付けが消さないためである。取得は `features/operations.md`「データベースのロック」と同じ手順で、`backups.lock.guard` の SQLite 接続で排他を取ってから `backups.lock` を作る。`backups.lock.guard` は消さない
- ロックは 60 秒まで待つ。ランナーの書き出しで取れなければ、その日のバックアップの失敗として `backup_status` に理由を書き、次の 03:00 まで取り直さない。起動時の片付けで取れなければ、ログに残して飛ばす (次のバックアップで片付く)
- 画面のサーバーは、保存する日数を保存したあとの片付けで `backups.lock` を 10 秒まで待つ。取れなければ片付けを飛ばし、200 で保存した値を返してログに残す (次のバックアップで片付く)
- バックアップのディレクトリは 0700、チャンクと索引のファイルは 0600 で作る
- ランナーは起動時の準備でも、新しい写しをとらないときは保持日数に合わせて古い写しとチャンクを片付ける
- バックアップの一覧と復元は、`backups/` の `.db.idx`、`.db.zst`、`.db` の順に優先して扱う

## API

会話の記録と設定の API は、次の節が正本である。

- 会話の結果の本文を返す API と、イベントの一覧の形は `features/conversation.md`「GET `/api/conversations/:id/events`」「GET `/api/conversations/:id/events/:seq/content`」参照
- 保存する日数の保存は `features/operations.md`「PUT `/api/settings/backup`」参照
- 設定の取得の `backup.retentionDays` は `features/operations.md`「GET `/api/settings`」参照

## 実装の配置

マイグレーションは、0051 と 0052 と同じく SQL と `meta/_journal.json` に手で足し、スナップショットは作らない。Drizzle Kit のスナップショットが `0050_snapshot.json` までしか無く、生成すると 0051 と 0052 の内容が重複するためである。

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 会話の記録の本文の圧縮と、ツールの実行の入力の縮小 → conversation_events | 共有 | `src/shared/conversation/event-storage.ts`、`src/shared/conversation/tool-input.ts` | 作る |
| `conversation_events` の `content_z` 列とマイグレーションの目録 → conversation_events | 共有 | `src/shared/db/schema.ts`、`src/shared/db/migrations/meta/_journal.json` | 足す |
| `content_z` 列を足すマイグレーション | 共有 | `src/shared/db/migrations/0053_event_content.sql` | 作る |
| 会話の記録の書き込みと読み出し | アダプター | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 起動時の旧い記録の圧縮 → conversation_events, settings | アダプター | `src/runner/modules/conversation/adapter/compact-conversation-events.ts` | 作る |
| ランナーの起動の順に記録の圧縮を足す | インフラ | `src/runner/main.ts` | 足す |
| 結果の本文の API で `content_z` を展開する | アダプター | `src/server/modules/conversation/adapter/repository.ts` | 足す |
| ツールの結果の形のスキーマと、画面へ返す形 | 共有 | `src/shared/events.ts` | 足す |
| 教訓の抽出で失敗した結果の本文を `content_z` から読む | アダプター | `src/runner/modules/flow/adapter/lesson-repository.ts` | 足す |
| バックアップのチャンクと索引の保存・読み出し・片付け → backups/ | 共有 | `src/shared/settings/backup-chunks.ts`、`src/shared/settings/backup-store.ts` | 作る |
| 残す日数の読み書き | 共有 | `src/shared/settings/backup-retention.ts` | 作る |
| 残す日数の設定の形とバックアップの名前 | 共有 | `src/shared/settings/settings-schema.ts`、`src/shared/settings/backup-paths.ts` | 足す |
| 日ごとのバックアップの書き出しと保持 → settings | アダプター、ユースケース | `src/runner/modules/settings/adapter/backup-files.ts`、`src/runner/modules/settings/usecase/backup.ts` | 足す |
| チャンクの写しの復元と一覧 | アダプター | `src/server/modules/settings/adapter/restore-files.ts` | 足す |
| 保存する日数の API と設定の取得 | API ハンドラ、アダプター、ユースケース | `src/server/modules/settings/adapter/routes.ts`、`src/server/modules/settings/adapter/dependencies.ts`、`src/server/modules/settings/domain/ports.ts`、`src/server/modules/settings/usecase/get-settings.ts` | 足す |
| 保存する日数を保存する処理 | ユースケース | `src/server/modules/settings/usecase/save-backup.ts` | 作る |
| 設定画面の「保存する日数」 | UI | `src/front/pages/settings.tsx`、`src/front/lib/settings-store.ts`、`src/front/components/settings/SettingsForm.tsx` | 足す |
| 過去の会話の削除の対象を選ぶ (完了しているか・教訓の状態は `lessonStatus` で求める。取り下げの会話は消さない) | ドメイン | `src/shared/lessons/consumed-conversations.ts` | 足す |
| 過去の会話の削除と空き領域の片付け。削除の直前に完了のままと消費済みを確かめ直す → conversations, lesson_scans, lesson_failures, notifications, stock_items, cli_session_imports, image_blobs, settings | アダプター | `src/runner/modules/conversation/adapter/cleanup-conversations.ts` | 作る |
| 毎日 03:30 の削除の予定 | ユースケース | `src/runner/modules/conversation/usecase/cleanup-schedule.ts` | 作る |
| ランナーの起動の順に削除の予定を足す | インフラ | `src/runner/main.ts` | 足す |
| 終了の通知の取り下げ (`conversation-end-withdraw:<会話の id>`) と利用枠切れの記録の接頭辞を共有する | 共有、アダプター | `src/shared/ipc.ts`、`src/server/modules/inbox/domain/notification.ts` | 足す |
| 消した会話の知らせ (`conversations_deleted`) と、その配信 | 共有、画面のサーバーの組み立て | `src/shared/ipc.ts`、`src/server/ws-hub.ts` | 足す |
| 消した通知の ID をそのまま使い、push の取り下げと `notification_dismissed` の配信をする | ユースケース、ドメイン | `src/server/modules/inbox/usecase/notify.ts`、`src/server/modules/inbox/domain/notification.ts` | 足す |
| 実データの写しで大きさと削除の結果を確かめる | テスト | `src/runner/modules/conversation/adapter/storage-verification.integration.test.ts` | 作る |
| 実データの写しで会話と結果の API の応答時間を確かめる | テスト | `src/server/modules/conversation/adapter/storage-performance.integration.test.ts` | 作る |

## エッジケースの決定

1. 空・最小データ: 本文が空の結果は 0 行として保存し、開くと出力なしの行を出す。候補が無い会話は、完了して抽出が済んでいれば削除の対象にする。取り下げの会話は候補が無くても削除の対象にしない。バックアップが 1 つも無いときは、一覧を空にする
2. 上限・境界値: 本文は 64 KiB までを保存し、行数は切ったあとの本文から数える。チャンクは 256 KiB とし、最後のチャンクは短くてよい。残す日数は 1〜365 の整数とする
3. エラー時に利用者へ見えるもの: 保存する日数が整数でないか範囲の外なら、設定の API は 400 `invalid_input` を返し、値を変えない。保存に失敗したら 500 を返して値を変えない。保存は成功して片付けに失敗したら (ロックが取れないときを含む)、200 で保存した値を返し、片付けの失敗はログに残す (次のバックアップで片付く)。チャンクが欠けているか壊れているときは復元に失敗し、理由を復元の結果に残す。`last_restore` 以外は元のデータベースを変えない。起動時の圧縮に失敗したときは、理由を端末のログに出し、ランナーの起動を失敗させる
4. 並行操作・二重実行: 起動時の圧縮は印で 1 回に限り、途中で止まっても再開できる。ランナーの 03:00 のバックアップと 03:30 の削除は、同じランナーで順に行う。設定の保存で日数を変えたときは、画面のサーバーがその場で古い写しを片付ける。バックアップの書き出しとチャンクの片付けは、状態のディレクトリの `backups.lock` で直列にし、書き出し中のチャンクを消さない
5. 再表示時の整合: 設定を保存したあとは、設定の画面がサーバーから読み直して新しい日数を出す。イベントの一覧は保存した `lines` を返し、本文は結果を開く API から読む。旧い記録でも、`lines` が無ければ本文から数えて返す
6. 表示の寿命: 設定の保存の失敗と成功のメッセージは、既存の設定の保存のメッセージと同じに消える。バックアップと削除の結果は端末のログに残し、画面に一時的な表示を足さない
7. 送る前のデータ: 設定画面の「保存する日数」は、保存するまで編集中の値だけを持ち、Esc で取り消す。既存の数値の欄の規則に従う
8. 状態の移り変わり: 削除の対象の判定は、完了しているか・抽出が済んだか・候補が消費済みかの組み合わせで決まる。記録の圧縮は、印があるか・旧い記録が残っているかで決まる。どちらも移り変わる状態を持たない
9. 自動で進むこと: 次の処理は開発者の操作なしに進む。起動時の記録の圧縮、毎日 03:00 のバックアップと保持の整理、毎日 03:30 の削除と空き領域の片付け、設定を保存したときの片付け。失敗した圧縮は次の起動で続きから行い、失敗したバックアップと削除は次の予定まで取り直さない
10. 端末と画面をまたぐこと: 保存する日数はサーバーに持ち、保存すると `settings_changed` を配信して別の端末の設定の画面も読み直す。バックアップと削除はランナーが行い、画面ごとに持つ状態は無い
11. 並びと数え方: バックアップの一覧は新しい順に並べる。残す日数は日ごとのバックアップだけを数え、復元の直前の写しは数えない。バックアップの大きさは、索引なら `sizeBytes`、圧縮したファイルならその大きさ、旧い `.db` なら圧縮していないファイルの大きさとする。本文の行数は、改行コードを `\n` にそろえたあとの空の行や空白だけの行を除いて数える
12. 既存への波及: 次の箇所を合わせて変える。`features/background-commands.md`「コマンドの束ね方と状況」は、自動で裏に回った複数行のコマンドを 1 行目までとする。`features/operations.md`「バックアップ」「データの削除」「設定の画面」「テスト方針」「エッジケースの決定」は、残す日数と新しい保存形式に合わせる。`docs/design/UI_SKETCH.html` の設定画面の「7 日分」と「保存する日数」欄も合わせる。`features/runtime.md`「会話の記録の種類」と `features/conversation.md`「ツールの結果を開く・隠す」は、本文の圧縮と `lines` の保存に合わせる。`features/lessons.md`「拾う会話の選び方」と `features/conversation-lifecycle.md`「削除」は、完了した会話の自動の削除と取り下げの会話の扱いに合わせる。`closed_at` 付きのチャットを完了に読み替える移行 (`docs/design/DESIGN.md`「会話の閉じる概念を無くす移行」) で、既存の閉じた会話が完了として削除の対象になる。会話の記録を読むテストのうち、`store.events` の `tool_result` の本文を直接見るものは、本文を `content_z` から読む形に直す。バックアップのファイル名と 7 日分を前提にするテスト (`src/runner/modules/settings/adapter/backup.test.ts`、`src/runner/backup-startup.integration.test.ts`、`src/shared/settings/backup-paths.prop.test.ts`、`src/server/modules/settings/adapter/restore.integration.test.ts`) は、チャンクの索引と設定した日数に合わせる。`backup` の形に `retentionDays` が要る設定の画面とサーバーのテスト (`src/front/pages/settings.test.tsx`、`src/front/pages/settings-restore.test.tsx`、`src/front/lib/settings-store.test.ts`、`src/front/components/settings/project-section.test.tsx`、`src/front/components/settings/KeymapSettings.test.tsx`、`src/front/pages/help-conversation.test.tsx`、`src/server/modules/settings/adapter/settings.integration.test.ts`) は、`retentionDays` と保存する日数の欄に合わせる。旧い `.db.zst` と `.db` のバックアップは、一覧と復元で今までどおり扱う

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-102）旧い形で保存した会話の記録は、ランナーの起動時に 1 回だけ縮められ、結果の本文を開くと今までどおり読める | 結合 |
| （US-102）ツールの結果の要約には保存した本文の行数が出て、結果を開くと本文が表示される | 結合 |
| （US-102）ツールの実行の行には今までどおりツール名と対象 (コマンドの 1 行目、ファイルのパスなど) が出る | 単体 |
| （US-102）自動で裏に回った複数行のコマンドは、コマンドの詳細で 1 行目までが出る | 結合 |
| （US-102）日ごとのバックアップは、同じ内容のチャンクを共有して保存され、設定した日数分 (既定 3 日) が残る | 結合 |
| （US-102）設定画面の「バックアップ」に「保存する日数」があり、1〜365 の整数を入れて保存できる | 単体 |
| （US-102）保存する日数を 1〜365 の整数で保存すると、その日数を超えた古い日ごとのバックアップと参照されなくなったチャンクがすぐに消える | 結合 |
| （US-102）設定画面の「保存する日数」に 1〜365 の整数でない値を入れて保存しようとすると、エラーが出て保存されない | 単体 |
| （US-102）保存する日数に 1〜365 の整数でない値を保存しようとすると、設定の API がエラーを返して保存されない | 結合 |
| （US-102）旧い `.db.zst` と `.db` のバックアップも一覧に出て、復元できる | 結合 |
| （US-102）改善案の流れで消費済みになった完了の会話 (教訓の抽出が最後まで終わり、候補がすべて捨てられたか、候補の教訓 (まとめ先を含む) の状態がすべて applied か dismissed になっている) は、ランナーが毎日 03:30 に削除し、参照されなくなった画像の実体も消す | 結合 |
| （US-102）教訓の抽出がまだの会話、改善案がまだ作られていない教訓がある会話、完了していない会話、取り下げの会話は、自動では消えない | 結合 |
| （US-102）スレッドに未消費の教訓が残るあいだは親の会話は消えず、自分で終えて消費済みになったスレッドは親が残っても消える | 結合 |
| （US-102）会話を自動で削除しても、その会話の候補と教訓は台帳に残り、再発の判定と教訓の一覧はその写しを使える | 結合 |
| （US-102）会話を自動で削除したあと、データベースのファイルの空き領域が片付けられ、ファイルの大きさが縮む | 結合 |
| （US-102）会話を自動で削除しても、worktree とブランチは消えない | 結合 |

E2E 対象動線: なし (設定の数値の欄は画面の単体テスト、保存と片付けは API の結合テスト、バックアップと削除はランナーの結合テストで確かめる)

- テストの前提: 結合は本物の SQLite と一時ディレクトリを使い、バックアップと削除の時刻は偽の時計で 03:00 と 03:30 を動かす
- テストの前提: 実データの写しでの検証は、現行の DB の写しを環境変数 `MANTRA_STORAGE_COPY` で渡し、`stat` でファイルの大きさを測る
