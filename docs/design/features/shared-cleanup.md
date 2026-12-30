# 共有の整理

- 種別: 機能設計書
- 対象 UC: なし (タスク説明から起こした)

## 何を作るか

mantra の共有のコードの契約と境界を機械で守れる形に整え、重複した定義、遅い読み出し、大きいファイル、コンテキスト間の依存を直す開発用の変更である。
画面のコードが Node 専用の共有モジュールを import すると lint の検査が落ちる。コンテキストが他のコンテキストを import しても lint の検査が落ちる。
会話の状態の応答のうち、マージの状態が契約に合わないときは無かったものとして扱う。正しい応答での画面の見た目と操作、API の入出力の形は変わらない。

**使う人**: mantra の開発者。

**流れ**:

1. 開発者が共有のコードやコンテキストのコードを変える。
2. 共有の契約の値は 1 か所に定義されているため、直す場所は 1 か所で済む。
3. 画面のコードが Node 専用の共有モジュールを import すると検査が落ちる。コンテキストが他のコンテキストを import しても検査が落ちる (テストとテストの補助を除く)。
4. 改善案の一覧を開くと、教訓の一覧の読み出しは改善案の件数によらず 1 回になる (改善案が 0 件なら読まない)。
5. 定期タスクの時刻の計算は、型とスキーマ、解析、計算、検証、整形のファイルに分かれ、直す場所が分かりやすい。

**主な決まり**:

- 共有の契約の値は 1 か所に定義し、ほかのファイルはそれを参照する。
- 会話の状態の応答は、マージの状態も契約に照らして確かめ、合わないときは無かったものとして扱う。
- 画面のコードは Node 専用の共有モジュールを import できない。
- コンテキストは他のコンテキストに依存しない (テストとテストの補助を除く)。共有する型・Port・規則は共有のコードに置き、組み立ては組み立ての場所で行う。
- 改善案の一覧の取得で、教訓の一覧の読み出しは 1 回だけ行う (改善案が 0 件なら読まない)。
- 時刻の計算は、型とスキーマ、cron の解析、発火時刻の計算、入力の検証、表示の整形に分ける。
- 正しい応答での画面の見た目と操作、API の入出力の形は変わらない。

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 会話の状態の応答の検証 (マージの状態の項目) | 契約 | 状態機械: 応答の形を確かめるだけで、状態の移り変わりを持たない |
| 共有の契約の値の正本 (モデル ID・開発者の発言の origin・会話の parts・回答の接頭辞・会話の状態の値・停止の理由の値・会話の種類・バックアップの圧縮の水準・worktree の注意の文) | なし | デシジョンテーブル: 定数を 1 か所に置いて参照するだけで、条件の組み合わせで結果を決めない |
| 画面から Node 専用の共有モジュールへの import の禁止 | なし | デシジョンテーブル: 禁止するモジュールの一覧を lint に渡すだけで、条件の組み合わせを評価しない |
| コンテキスト間の依存の禁止 | なし | デシジョンテーブル: コンテキストの組ごとに許す向きを決めず、どのコンテキストも他のコンテキストを import できないの 1 つだけにする |
| 共有へ移す型・Port と、組み立てで注入する操作 | なし | 状態機械: 移す型と注入する操作を決めるだけで、実行時に状態が移り変わらない |
| 改善案の一覧の読み出しの回数 | なし | 不変条件: 保存するデータの約束ではなく、一覧の取得の処理の中で読み出しを 1 回にまとめる |
| 定期タスクの時刻の計算の分割 | なし | 状態機械: 入出力を持たない関数を変更する理由ごとのファイルに分けるだけ |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 性能 | `performance.md`「決めること」「よくある手段と考慮すべきこと」「検証の手順」 | 改善案が増えても、一覧を開くときの教訓の一覧の読み出しの問い合わせが増えない | 一覧の取得 1 回につき、教訓の一覧の読み出し (`readLessons` の呼び出し) を 1 回にまとめる | 一覧の取得ごとに `readLessons` の呼び出しを 1 回に固定し、改善案の件数に比例させない。改善案 1 件ごとの変更の単位とコメントの読み出し、差分の取得は件数に比例したままでよい。個人の指示のリポジトリの設定の読み出しは回数の対象に含めない。同時数は 1 (開発者 1 人) で、目標は必須とする | 条件: 改善案 20 件と教訓 200 件 (教訓の候補と改善案の教訓の対応も同じ程度) の前提データを本物の SQLite に入れる。手順: `CI=1 vp test --run src/shared/improvements/read-repository.test.ts` で一覧を取得し、`readLessons` の呼び出し回数を数える。合格: 改善案が 20 件のとき 1 回、0 件のとき 0 回で、1 件のときと変わらない。一覧の内容 (改善案・教訓・変更の単位・コメント・判断の記録) が期待する値と完全に一致する |

当てはまらないと確認した特性:
- セキュリティ: 認証・権限・個人情報を扱わない。画面から Node 専用の共有モジュールへの import を禁じるのはビルドの境界で、接続元の制限や秘密の扱いを変えない
- アクセシビリティ: 画面を変えない
- データ量・境界: 保存するデータと件数の上限を変えない
- 同時実行・二重実行: 状態を書き換えない。一覧の読み出しの回数を減らすだけである
- 外部依存・障害: 外部のサービスに依存しない

## 入出力と振る舞い

### この機能の前提

- コンテキスト間の依存の規則と、画面のコードが Node 専用の共有モジュールを import できない規則は、DESIGN.md「層と依存の向き」が正本である
- 共有の契約の値の正本は、その値を使うスキーマとモジュールにある。ほかの機能設計書はそれらを参照する
- この機能が変えるのは共有のモジュール、コンテキストのコード、lint の設定、設計書、テストである

### 会話の状態の応答の検証

会話の状態の応答のスキーマは、マージの状態の項目も契約に照らして確かめる。形が合わないときは、その項目を無視して読み込みを続ける。

- `src/shared/conversation/api.ts` の `conversationSnapshotSchema` に `merge` と `prMerge` を足す
- `merge` は `mergeStatusSchema` (`src/shared/conversation/merge-status.ts`)、`prMerge` は `prMergeStatusSchema` (`src/shared/conversation/pr-merge-status.ts`) を `.nullable().catch(null)` にして確かめる
- 形が合わないときと項目が無いときは `null` になる。画面はマージの状態が無いものとして読み込みを続ける。工程がマージ承認で `merge` と `prMerge` が `null` のときは、今の `null` のときと同じく「マージ」と「PRマージ」のボタンを出す
- 決定: 形が合わないマージの状態は無視し、画面の読み込みは失敗させない。マージの状態が壊れた応答では、画面はマージの状態が無いときと同じになる
  理由: マージの状態が壊れていても、会話の本文とほかの操作は使えるようにする
  採らなかった案: 読み込みを失敗させる (壊れた状態を表示する心配は消えるが、会話を開けなくなる)

### 共有の契約の値の正本

値と検査の結果は変えず、定義を 1 か所に置いて参照するファイルを変える。

| 値 | 正本 | 参照するファイル |
| --- | --- | --- |
| モデル ID の形 (1〜100 文字の英数字と `.`・`_`・`:`・`-`) | `src/shared/agent.ts` の `modelIdSchema` | `src/shared/ipc.ts`、`src/shared/conversation/api.ts`、`src/shared/settings/default-agent.ts` |
| 開発者の発言の origin (5 つ。`schedule` を含まない) | `src/shared/activity/stage.ts` の `developerMessageOrigins` | `src/shared/progress/consultation-input.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` (2 か所)、`src/runner/modules/conversation/adapter/implementation-store.ts` |
| 会話の parts (14 個) と、その型 | `src/shared/ws.ts` の `conversationPartsSchema` | `src/shared/ipc.ts`、`src/runner/modules/conversation/usecase/runtime.ts` |
| 回答の接頭辞 (`開発者の回答:`) | `src/shared/recap/tool-questions.ts` の `answerMessagePrefix` | `src/shared/events.ts` |
| 会話の状態の値 (7 つ) と停止の理由の値 (6 つ) | `src/shared/events.ts` の `runStateSchema`・`stopReasonSchema` | `src/shared/api/worktree.ts`、`src/shared/db/schema.ts` |
| 会話の種類 (2 つ) | `src/shared/conversation/api.ts` の `conversationKindSchema` と `ConversationKind` 型 | `src/shared/ipc.ts`、`src/shared/db/schema.ts`、`src/shared/lessons/consumed-conversations.ts`、`src/shared/conversation/store.ts` |
| バックアップのチャンクの圧縮の水準 (9) | `src/shared/settings/backup-chunks.ts` の `backupCompressionLevel` | `src/shared/settings/backup-codec.ts` |
| GitHub から既定ブランチを取得できなかったときの注意の文 | `src/shared/workspace/worktree-preparation.ts` の `worktreeFetchNotice` | `src/shared/workspace/worktree-creation.ts` |

- `src/shared/activity/turn-origin.ts` と `src/shared/conversation/sqlite-agent-switch.ts` の開発者の origin の一覧は `schedule` を含む 6 つの値である。前者はターンの始まりの分類、後者は切り替え先へ渡す履歴の読み出しの別の意味である
- 質問への返信として数える 4 つの値の一覧は、`src/shared/conversation/sqlite-question.ts`、`src/runner/modules/conversation/adapter/merge-approval-store.ts`、`src/runner/modules/conversation/adapter/pr-merge-store.ts` にある (`features/recap.md`「判断待ちの質問」)。これらも変えない
- `src/shared/ipc.ts` の `switchAgentIpcSchema` の `model_override` と `src/shared/conversation/api.ts` の `modelOverrideSchema` は `modelIdSchema` の `nullable()` に、`src/shared/settings/default-agent.ts` の `defaultModelSchema` は `modelIdSchema` にする。`src/shared/ipc.ts` の `agentChangeReplySchema` の `model_override` は応答の形なので変えない

### 画面から Node 専用の共有モジュールへの import の禁止

- 画面のコード (`src/front/**`) の `no-restricted-imports` に、Node 専用の共有モジュールのパターンを足す。Node 専用とは、Node の組み込みモジュール、または `better-sqlite3`・`sharp`・`node-pty`・`drizzle-orm` を (型だけの import も含めて) 直接または共有のモジュールを通して import する共有のモジュールである
- 対象は `src/shared` の `.ts` ファイルで、`*.test.ts` を除く。テストの補助 (`test-helpers.ts`) は含める
- 一覧は `scripts/shared-node-boundary.ts` に置き、`vite.config.ts` がそれを読む
- 一覧が実際の Node 専用の共有モジュールをすべて覆うことを `scripts/shared-node-boundary.test.ts` で確かめる。共有に Node 専用のモジュールを足したのに一覧に無ければ、このテストが落ちる
- 違反する import を書くと `vp check` がメッセージ「境界違反: src/front は Node 専用の共有モジュールを import できない。ブラウザで動く型と関数は src/shared のブラウザ向けのモジュールに置く。」で落ちる

### コンテキスト間の依存を無くす

コンテキストは、同じプロセスの他のコンテキストを import しない。複数のコンテキストが使う型・Port・規則は `src/shared` に移し、コンテキストの実装どうしの結び付けは組み立ての場所で行う。

- 決定: コンテキストは他のコンテキストに依存しない
  理由: 依存の向きの表に例外を残すと、どの向きが意図した依存か読む側が判断できない。共有するものは `src/shared` に置き、実装の結び付けは組み立ての場所に集める
  採らなかった案: 今の依存をそのまま表にして固定する (変更は小さいが、コンテキスト間の依存が残る)
- `vite.config.ts` の `no-restricted-imports` で、画面のサーバーとランナーのすべてのコンテキストが、同じプロセスの他のコンテキストのどのファイルも import できないようにする。テストの補助 (`test-support`) とテストのファイルは除く
- `withConversationAdmission` を `src/shared/conversation/operation.ts` に移すとき、引数は `ConversationRuntime` ではなく、そこで定義する最小の型 (`store.get`・`releases.has`・`serial` を持つ `AdmissionRuntime`) にする。`StockConversationPort` はこの型を満たす
- 違反する import を書くと `vp check` がメッセージ「依存の向き違反: <プロセス> の <コンテキスト> は他のコンテキストに依存できない。共有する型・Port・規則は src/shared に置き、組み立ては app.ts で行う。」で落ちる
- 組み立ての場所は、ランナーが `src/runner/app.ts`、画面のサーバーが `src/server/runtime.ts`、`src/server/main.ts`、`src/server/dev.ts`、`src/server/app.ts` である

#### 共有へ移すもの

| 移すもの | 今の場所 (`src/` からの相対) | 新しい置き場所 | 使うコンテキスト |
| --- | --- | --- | --- |
| `Clock` | `runner/modules/conversation/domain/clock.ts` | `src/shared/clock.ts` | flow、schedule、settings、conversation |
| `AgentPort` とその型 (`AppTool`・`AppToolContent`・`AppToolResult`・`FinishedTool` を含む) | `runner/modules/conversation/domain/agent-port.ts`、`runner/modules/conversation/domain/timeline-reminders.ts` | `src/shared/agent-port.ts` | flow、recap、schedule、conversation |
| `AppToolRegistry` (`AppTool` の型は `AgentPort` と同じ `src/shared/agent-port.ts` に置く) | `runner/modules/conversation/usecase/app-tool-registry.ts` | `src/shared/agent-tools.ts` | flow、pull-request、recap、schedule、conversation |
| `classifyStop` と停止の型 | `runner/modules/conversation/domain/stop-reason.ts` | `src/shared/conversation/stop-reason.ts` | flow、conversation |
| `ImagePort`・`ImageWritePort` と画像の型 (`LoadedImage`・`ImageReadError`・`ImageWriteError`) | `runner/modules/conversation/domain/image-port.ts` | `src/shared/images/ports.ts` | stock、conversation |
| `Conversation`・`ConversationStore` とエラーの型 | `runner/modules/conversation/domain/conversation-store.ts` | `src/shared/conversation/store.ts` | flow (Port の型で使う)、recap、stock、conversation |
| マージ承認の型と `GhIssues` | `runner/modules/conversation/domain/merge-approval.ts` | `src/shared/conversation/merge-approval.ts` | pull-request、conversation |
| 質問の答えの整形 (`answerBlock`・`formatAskDeveloperAnswer` と型) | `runner/modules/conversation/usecase/ask-developer.ts` | `src/shared/recap/ask-developer.ts` | recap、conversation |
| `RunOptions` と配達の型・`prepareAcceptance` | `runner/modules/conversation/usecase/run-options.ts` | `src/shared/conversation/run-options.ts` | stock、conversation |
| `OperationError`・`DeliveryError`・`SendInput`・`InputAcceptance`・`DeliveryOptions`・`activeStates`・`conflict`・`InputRefused`・`withConversationAdmission` を移し、`start` の入力の型を `StartInput` として切り出す | `runner/modules/conversation/usecase/runtime.ts`、`runner/modules/conversation/usecase/start.ts` | `src/shared/conversation/operation.ts` | flow、stock、conversation |
| `EndWorktreeTarget` | `server/modules/workspace/domain/worktree-ports.ts` | `src/shared/workspace/end-worktree-target.ts` | conversation、workspace |
| worktree の作成予約と照合、作成、片付け、予約の再開の規則 (`worktree-conversation.ts`) | `runner/modules/conversation/usecase/worktree-conversation.ts` | `src/shared/workspace/worktree-conversation.ts` | conversation、schedule |
| `workspaceNotFound` | `server/modules/workspace/usecase/workspaces.ts` | `src/shared/api/workspaces.ts` | conversation、workspace |

#### 組み立てで注入する操作

| コンテキスト | Port の置き場所 | 注入する操作 | 組み立てる場所 |
| --- | --- | --- | --- |
| ランナー flow | `src/runner/modules/flow/domain/conversation-port.ts` | 会話の実行を止める操作: 会話の読み出し、実行中かの確認、`closing` の状態、直列化 (更新中の操作を許す指定を含む)、停止、割り込み、記録、タイマーの取り消し (`ProjectStopPort`) | `src/runner/app.ts` |
| ランナー schedule | `src/runner/modules/schedule/domain/conversation-port.ts` | 会話を読む (`store`)・既存の会話へ送る・新しい会話を始める (`ScheduleConversationPort`) | `src/runner/app.ts` |
| ランナー stock | `src/runner/modules/stock/domain/conversation-port.ts` | ストックが使う会話の操作: 会話の読み書き (`store`)、`closing`、`releases`、直列化 (`serial`)、`record`、`partsChanged`、`restoreWorktree`、配達 (`deliver`)、開始 (`start`)、`RunOptions` への登録と配達の準備 (`runOptions`)、時計・ID・ログ・画像・AI の実行の Port (`options`) (`StockConversationPort`) | `src/runner/app.ts` |
| 画面のサーバー conversation | `src/server/modules/conversation/domain/workspace-port.ts` | worktree の予約・予約の取り消し・読み出し・作成中の確認と、終わった会話の worktree とマージの片付け (`ConversationWorkspacePort`) | `src/server/runtime.ts`、`src/server/main.ts`、`src/server/dev.ts`、`src/server/app.ts` |
| 画面のサーバー stock | 新しい Port は作らない | `readFile` が受け取る共有の型 `WorkspaceReadDependencies` に合わせる | `src/server/main.ts`、`src/server/dev.ts` |

- ランナーの Port は、`ConversationRuntime` が持つメソッドのうちそのコンテキストが使うものだけを持つ。`src/runner/app.ts` が `ConversationRuntime` から Port を作り、依存を組み立てる関数に渡す
- 画面のサーバーの Port は、workspace の usecase と repository から `src/server/runtime.ts` などが作る
- 移したモジュールを import しているファイルとテストは、新しいパスから import する。移動したモジュールを指す設計書のパスも新しいパスに直す

### 改善案の一覧の読み出し

- `createImprovementReader` (`src/shared/improvements/read-repository.ts`) の `list` は、改善案の行を読んだあと、教訓の一覧の読み出し (`readLessons`) と個人の指示のリポジトリの設定の読み出しを 1 回だけ行う
- `readLessons` (`src/shared/lessons/lesson-read-repository.ts`) は、教訓・教訓の候補・改善案の教訓の対応を読む 3 つの問い合わせを流す。回数の目標は `readLessons` の呼び出しで数え、3 つの問い合わせの回数では数えない
- 改善案が 0 件のときは `readLessons` を呼ばない (0 回)
- 改善案ごとの変更の単位・コメント・差分の取得は、今までどおり改善案ごとに行う
- 一覧と詳細の返す内容は変えない

### 定期タスクの時刻の計算の分割

- `shared/schedule/timing.ts` (685 行) を、変更する理由ごとに次の 5 ファイルに分け、`timing.ts` は消す。使う側は目的のファイルから直接 import する
  - `timing-schema.ts`: 型と Zod のスキーマ (`Timing`・`StoredTiming`・`TimingValidation`・`timingInputSchema`・`storedTimingSchema`)、`clockTimePattern`、`publicTiming`、`isClockTime`、`daysInMonth`、`parseOnceAt`
  - `cron.ts`: cron の式の解析と正規化 (`parseCronExpression`・`normalizeCronExpression`)
  - `occurrence.ts`: ローカル時刻と発火時刻の計算 (`localParts`・`localToEpoch`・`nextOccurrence`・`latestDueOccurrence`・`systemTimeZone`)
  - `timing-validation.ts`: 入力の検証と保存の形 (`validateTiming`・`timingIntervalChanged`・`withAnchor`)
  - `timing-format.ts`: 表示の整形 (`frequencyLabel`・`formatOffsetIso`・`formatLocalDateTime`・`formatLocalTime`・`formatLocalTimeSeconds`・`formatLocalShort`・`formatRelativeUntil`)
- `runner/modules/schedule/domain/timing.ts` の re-export も消す。使う側 (`src/runner/modules/schedule/domain/timing.test.ts`) は新しいファイルから直接 import する
- import を変えるファイルは 24 ファイルと `src/runner/modules/schedule/domain/timing.test.ts` (計 25 ファイル) で、`src/shared/schedule/task.ts`・`src/shared/schedule/api.ts`・`src/shared/db/schema.ts` を含む。設計書の時刻の計算のファイルの参照も新しいファイルのパスに直す
- 公開する関数の名前・引数・戻り値と振る舞いは変えない

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 会話の状態の応答のスキーマに `merge` と `prMerge` を足し、`switchConversationAgentSchema` のモデル ID の検査を `modelIdSchema` に寄せる | 共有 | `src/shared/conversation/api.ts` | 足す |
| 操作の形のモデル ID の検査と会話の種類を正本から引き、ランナーからの知らせ (`conversation_parts`) の parts の列挙を正本から引く | 共有 | `src/shared/ipc.ts` | 足す |
| 会話の parts の列挙の正本 (`conversationPartsSchema`) | 共有 | `src/shared/ws.ts` | 足す |
| 既定のモデルの検査を `modelIdSchema` に寄せる | 共有 | `src/shared/settings/default-agent.ts` | 足す |
| 相談の入力の開発者の origin を `developerMessageOrigins` に寄せる | 共有 | `src/shared/progress/consultation-input.ts` | 足す |
| 題名を付ける発言と SQL の開発者の origin を `developerMessageOrigins` に寄せる | インフラ (Repository) | `src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| マージの承認の開発者の発言を読む SQL の origin を `developerMessageOrigins` に寄せる | インフラ (Repository) | `src/runner/modules/conversation/adapter/implementation-store.ts` | 足す |
| 回答の接頭辞を `answerMessagePrefix` から引く | 共有 | `src/shared/events.ts` | 足す |
| worktree の一覧の会話の状態を `runStateSchema` から引く | 共有 | `src/shared/api/worktree.ts` | 足す |
| バックアップの圧縮の水準を 1 か所の定義から引く | 共有 | `src/shared/settings/backup-codec.ts` | 足す |
| GitHub から既定ブランチを取得できなかったときの注意の文を 1 か所の定義から引く | 共有 | `src/shared/workspace/worktree-creation.ts` | 足す |
| 会話の parts の型を `conversationPartsSchema` から導き、移した型・Port を共有から引く | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 会話の状態・停止の理由・会話の種類の型を共有の正本から引く | 共有 | `src/shared/db/schema.ts` | 足す |
| 会話の種類を共有の型から引く | 共有 | `src/shared/lessons/consumed-conversations.ts` | 足す |
| 会話の種類のスキーマと型 (`conversationKindSchema`・`ConversationKind`) を置き、ランナーからの操作の形で使う | 共有 | `src/shared/conversation/api.ts` | 足す |
| Node 専用の共有モジュールの一覧と、共有のモジュールの import をたどって一覧を作る処理 | スクリプト | `scripts/shared-node-boundary.ts` | 作る |
| Node 専用の共有モジュールの一覧が実際の一覧を覆うことのテスト | テスト | `scripts/shared-node-boundary.test.ts` | 作る |
| 画面から Node 専用の共有モジュールへの import の禁止と、コンテキスト間の依存の禁止の lint の規則 | ビルド | `./vite.config.ts` | 足す |
| 時刻の型と Zod のスキーマ | 共有 | `src/shared/schedule/timing-schema.ts` | 作る |
| cron の式の解析と正規化 | 共有 | `src/shared/schedule/cron.ts` | 作る |
| ローカル時刻と発火時刻の計算 | 共有 | `src/shared/schedule/occurrence.ts` | 作る |
| 時刻の入力の検証と保存の形 | 共有 | `src/shared/schedule/timing-validation.ts` | 作る |
| 時刻の表示の整形 | 共有 | `src/shared/schedule/timing-format.ts` | 作る |
| 時刻の計算を直接 import するようにする | 画面・サーバー・ランナー・共有 | `src/front/desktop.tsx`、`src/front/lib/schedule/api.ts`、`src/front/lib/schedule/store.ts`、`src/front/pages/schedule/schedule-page.tsx`、`src/front/pages/schedule/schedule-records.tsx`、`src/front/pages/schedule/schedule-detail-page.tsx`、`src/front/pages/schedule/editor-state.ts`、`src/front/components/conversation/ScheduleClock.tsx`、`src/front/components/board/inbox-board.tsx`、`src/front/phone/PhoneApp.tsx`、`src/front/phone/screens/ConversationScreen.tsx`、`src/front/phone/screens/ScheduleScreens.tsx`、`src/runner/app.ts`、`src/runner/modules/schedule/usecase/schedule-service.ts`、`src/runner/modules/schedule/usecase/deliver.ts`、`src/runner/modules/schedule/adapter/schedule-repository.ts`、`src/runner/modules/schedule/adapter/schedule-tools.ts`、`src/runner/modules/schedule/domain/timing.prop.test.ts`、`src/server/modules/schedule/adapter/repository.ts`、`src/server/modules/conversation/adapter/repository.ts`、`src/server/modules/inbox/adapter/inbox-repository.ts`、`src/shared/schedule/task.ts`、`src/shared/schedule/api.ts`、`src/shared/db/schema.ts` | 足す |
| 時刻の計算の直接 import のテスト | テスト | `src/runner/modules/schedule/domain/timing.test.ts` | 足す |
| 改善案の一覧の読み出しで、教訓の一覧と設定を 1 回だけ読む | インフラ (Repository) | `src/shared/improvements/read-repository.ts` | 足す |
| 改善案の一覧の読み出しの回数と内容のテスト | テスト | `src/shared/improvements/read-repository.test.ts` | 作る |
| ランナーで複数のコンテキストが使う時計の型 | 共有 | `src/shared/clock.ts` | 作る |
| ランナーで複数のコンテキストが使う AI の実行の Port | 共有 | `src/shared/agent-port.ts` | 作る |
| ランナーで複数のコンテキストが使うアプリのツールの型と登録 | 共有 | `src/shared/agent-tools.ts` | 作る |
| 停止の理由の分類 | 共有 | `src/shared/conversation/stop-reason.ts` | 作る |
| 画像の読み書きの Port | 共有 | `src/shared/images/ports.ts` | 作る |
| 会話の記録の読み書きの Port と型 | 共有 | `src/shared/conversation/store.ts` | 作る |
| マージ承認の型 | 共有 | `src/shared/conversation/merge-approval.ts` | 作る |
| 質問の答えの整形 | 共有 | `src/shared/recap/ask-developer.ts` | 作る |
| 会話の配達の準備と選択肢 | 共有 | `src/shared/conversation/run-options.ts` | 作る |
| 会話の操作の型と小さな規則 | 共有 | `src/shared/conversation/operation.ts` | 作る |
| worktree の片付けの対象の型 | 共有 | `src/shared/workspace/end-worktree-target.ts` | 作る |
| ワークスペースが見つからないときのエラー | 共有 | `src/shared/api/workspaces.ts` | 足す |
| 会話の実行を止める操作の Port | ドメイン | `src/runner/modules/flow/domain/conversation-port.ts` | 作る |
| 定期タスクが会話を読む・送る・始める操作の Port | ドメイン | `src/runner/modules/schedule/domain/conversation-port.ts` | 作る |
| ストックが会話を扱う操作の Port | ドメイン | `src/runner/modules/stock/domain/conversation-port.ts` | 作る |
| 画面のサーバーの会話が worktree とマージの片付けを頼む Port | ドメイン | `src/server/modules/conversation/domain/workspace-port.ts` | 作る |
| ランナーの Port の組み立てと注入 | 組み立て | `src/runner/app.ts` | 足す |
| 画面のサーバーの Port の組み立てと注入 | 組み立て | `src/server/runtime.ts`、`src/server/main.ts`、`src/server/dev.ts`、`src/server/app.ts` | 足す |
| 止める会話の Port を使う | ユースケース | `src/runner/modules/flow/usecase/stop-project.ts` | 足す |
| 会話を読む・送る・始める Port を使う | ユースケース | `src/runner/modules/schedule/usecase/deliver.ts`、`src/runner/modules/schedule/usecase/deliver-worktree.ts` | 足す |
| 会話を扱う Port を使う | ユースケース | `src/runner/modules/stock/usecase/send-stock.ts`、`src/runner/modules/stock/usecase/start-stock-thread.ts`、`src/runner/modules/stock/usecase/propose-thread-finish.ts`、`src/runner/modules/stock/usecase/stock-send-refused.ts` | 足す |
| 会話を扱う Port を使う | アダプター | `src/runner/modules/stock/adapter/dependencies.ts` | 足す |
| worktree とマージの片付けの Port を使う | アダプター | `src/server/modules/conversation/adapter/lifecycle-dependencies.ts`、`src/server/modules/conversation/adapter/worktrees.ts` | 足す |
| worktree の片付けの対象の型を共有から引く | ドメイン | `src/server/modules/conversation/domain/lifecycle.ts` | 足す |
| ワークスペースが見つからないときのエラーを共有から引く | アダプター | `src/server/modules/conversation/adapter/stats-repository.ts` | 足す |
| `readFile` に共有の型 `WorkspaceReadDependencies` を渡す | アダプター | `src/server/modules/stock/adapter/dependencies.ts` | 足す |
| コンテキスト間の依存の規則と共有のモジュールの説明 | 文書 | `docs/design/DESIGN.md`、`docs/ARCHITECTURE.md`、`docs/design/OVERVIEW.md` | 足す |
| 移したモジュールを import しているファイル (コンテキストの中のファイルを含む) とテストの補助の import 先を変える (例: `src/test/session-mock.ts`、`src/runner/git-ports.ts`、`src/server/modules/workspace/adapter/worktree-conversation-test-support.ts`) | テスト・組み立て | `src/test/session-mock.ts`、`src/runner/git-ports.ts`、`src/server/modules/workspace/adapter/worktree-conversation-test-support.ts` | 足す |
| 移したモジュールを指す設計書のパスを新しいパスに直す | 文書 | `docs/design/DESIGN.md`、`docs/design/features/agent.md`、`docs/design/features/background-commands.md`、`docs/design/features/conversation.md`、`docs/design/features/harness.md`、`docs/design/features/improvements.md`、`docs/design/features/inbox.md`、`docs/design/features/lessons.md`、`docs/design/features/merge-approval.md`、`docs/design/features/question-answer.md`、`docs/design/features/runtime.md`、`docs/design/features/scheduled-task-chat.md`、`docs/design/features/scheduled-tasks.md`、`docs/design/features/status-line.md`、`docs/design/features/stock-thread.md`、`docs/design/features/work-monitor.md`、`docs/design/features/worktree-preparation.md`、`docs/design/features/worktree-terminal.md` | 足す |

## エッジケースの決定

1. 空・最小データ: 改善案が 0 件のとき、一覧の取得は `readLessons` を呼ばない (0 回)。1 件以上のときは 1 回呼ぶ。会話の状態の応答に `merge` と `prMerge` が無い、または形が合わないときは `null` として読み込める
2. 上限・境界値: Node 専用の共有モジュールの一覧は、`src/shared` の `*.test.ts` を除くファイルをたどって作る (テストの補助も含める)。Node の組み込みモジュールと Node 専用のライブラリに届くものをすべて含む。一覧から漏れたモジュールがあればテストが落ちる。モデル ID の形 (1〜100 文字)、会話の parts (14 個)、開発者の origin (5 つ)、会話の状態の値 (7 つ) の値と数は変えない
3. エラー時に利用者へ見えるもの: 会話の状態の応答の `merge` か `prMerge` の形が合わないとき、その項目は `null` になり、画面の読み込みは続く。工程がマージ承認なら、今の `null` のときと同じく「マージ」と「PRマージ」のボタンが出る。lint の違反は `vp check` が規則のメッセージで落ちる
4. 並行操作・二重実行: 該当なし (状態を書き換えない。読み出しの回数を減らし、依存の結び付けを変えるだけである)
5. 再表示時の整合: 該当なし (正しい応答での表示する内容を変えない)
6. 表示の寿命: 該当なし (画面を変えない)
7. 送る前のデータ: 該当なし (送る前のデータを変えない)
8. 状態の移り変わり: 該当なし (状態を持たない)
9. 自動で進むこと: 該当なし (自動で進む処理を変えない)
10. 端末と画面をまたぐこと: 該当なし (端末ごとの状態を変えない)
11. 並びと数え方: 改善案の一覧の並び順と内容は変えない。教訓の一覧の読み出しの回数は、一覧の取得 1 回につき `readLessons` の呼び出し 1 回とし、改善案が 0 件なら 0 回とする
12. 既存への波及:
   - `conversationSnapshotSchema` で `merge` と `prMerge` を確かめる。サーバーは両方を常に返す (`src/server/modules/conversation/adapter/http.ts`)。画面のテストの見本 (`src/front/lib/status-line/status-line.test.tsx` など) は項目を持たないが、`null` になるので変えなくてよい。壊れた `merge` を渡すと読み込めて `null` になることを確かめるテストを足す
   - `defaultModelSchema` は `src/shared/settings/default-agent.ts` の中だけで使う。参照するファイルを変えても外の型と検査は変わらない。`agentChangeReplySchema` の `model_override` は変えない
   - 開発者の origin の 5 つの一覧は、SQL の 2 か所と配列の 2 か所を正本の `developerMessageOrigins` の参照に変える。`schedule` を含む 6 つの一覧 (2 か所) と 4 つの一覧 (3 か所) は別の意味なので変えない
   - `conversationPartsSchema` の 14 個の値は変えない。ランナーの runtime の `ConversationPart` 型は今の 13 個 (workspace が無い) から 14 個に増える (型だけの変更)。IPC・WS・ランナーの runtime がこのスキーマの列挙と型を使うことは issue の DoD の `rg` で確かめる
   - `src/shared/db/schema.ts` の `ConversationRunState`・`ConversationStopReason`・`ConversationKind` と、`src/shared/ipc.ts` と `src/shared/lessons/consumed-conversations.ts` の会話の種類を、共有の正本の型とスキーマから引く
   - 移すモジュールを import しているファイルとテスト・テストの補助 (`src/test/session-mock.ts`、`src/runner/git-ports.ts`、`src/server/modules/workspace/adapter/worktree-conversation-test-support.ts` など) の import 先を新しいパスに変える。移したモジュールを指す設計書のパスも新しいパスに直す
   - ランナーと画面のサーバーの組み立ての場所 (`src/runner/app.ts`、`src/server/runtime.ts`、`src/server/main.ts`、`src/server/dev.ts`、`src/server/app.ts`) で Port を組み立てる。テストの補助 (`test-support`) も Port を渡す形に合わせる
   - 新しい lint の規則は、コンテキスト間の依存を全部なくしてから当て、今のコードで落ちないことを `vp check` で確かめる
   - 時刻の計算の import 先を新しい 5 ファイルに変える (24 ファイルと `timing.test.ts`、計 25 ファイル)。設計書の参照も直す。公開名と振る舞いは変えない
   - 既存のテストのうち移したモジュールを import しているものは import 先を変える

## テスト方針

| 確かめること (タスク説明から起こした) | レベル |
| --- | --- |
| 会話の状態の応答の `merge` と `prMerge` が契約に合わない形のとき、その項目は `null` として扱われ、画面の API の読み込みは成功する | 単体 |
| 会話の状態の応答に `merge` と `prMerge` が無くても読み込め、`null` として扱う | 単体 |
| モデル ID・開発者の発言の origin・会話の parts・回答の接頭辞・会話の状態の値・停止の理由の値・会話の種類・バックアップの圧縮の水準・worktree の注意の文の定義を 1 か所に寄せても、振る舞いは変わらない | なし (定義の参照先を付け替えるだけで分岐も状態も変えない。壊れれば型検査か既存のテストですぐ分かる。古い定義が消えたことは issue の DoD の `rg` で確かめる) |
| 改善案の一覧の取得で、`readLessons` の呼び出しが改善案の件数によらず 1 回になり (0 件なら 0 回)、一覧の内容は変わらない | 結合 |
| Node 専用の共有モジュールの一覧が、実際に Node 専用の共有モジュールをすべて覆う | 単体 |
| 画面のコードから Node 専用の共有モジュールを import すると `vp check` が落ちる | なし (分岐の無い lint の設定で、壊れれば設定ミスとしてすぐ分かる。lint は `vp check` が確かめ、実装時に違反する一時ファイルを置いて落ちることを確かめる) |
| コンテキストが他のコンテキストを import すると `vp check` が落ちる | なし (分岐の無い lint の設定で、壊れれば設定ミスとしてすぐ分かる。lint は `vp check` が確かめ、実装時に違反する一時ファイルを置いて落ちることを確かめる) |
| コンテキスト間の依存を無くしても、会話・worktree・stock・flow・schedule の振る舞いは変わらない | なし (依存の結び付けを変えるだけで分岐や計算を変えない。既存の単体・結合・E2E のテストがそのまま通ることで確かめ、コンテキスト間の import が無いことは lint と issue の DoD の `rg` で確かめる) |
| 定期タスクの時刻の計算の公開する関数が、分割後も同じ値と次の回の計算結果を返す | 単体 |

E2E 対象動線: なし (画面を変えない開発用の変更)
