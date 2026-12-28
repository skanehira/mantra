# 定期タスク

- 種別: 機能設計書
- 対象 UC: UC-019 (docs/design/USECASES.md)

## 何を作るか

決まった時刻や繰り返しの規則で、あらかじめ決めた指示を会話に届ける機能である。

**使う人**: 開発者と AI。

**流れ**:

1. 開発者が会話で AI に頼むか、PC の左のツリーかスマホの下のタブの「定期タスク」を開いて作る
2. 時刻になると、指示が選んだ会話に届く。実行のたびに新しい会話を作ることもできる
3. 会話の AI は、届いた指示を読んで作業を始める
4. 開発者は一覧と詳細で、次に実行する時刻と配達の記録を見て、一時停止・再開・今すぐ実行・編集・削除をする
5. 会話の見出しの時計と一覧の印から、その会話に結び付いたタスクを確かめられる

**主な決まり**:

- 時刻は Mac のタイムゾーンで解釈し、1 回・N 分/時間ごと・毎日・毎週・毎月・cron の 6 種で指定できる (cron は 5 項目) (BR-173)
- 配達先は、既存の会話、最初の実行で 1 つ作って使い回す会話、実行のたびに新しく作る会話の 3 種である。新しい会話は選んだプロジェクトのディレクトリで始める (BR-174)
- 時刻の指示は AI を止めずに届け、AI が作業中ならその番が終わってから届ける (BR-175)
- 配達は前の配達から 60 秒空け、記録はタスクごとに最新 200 件・30 日分を残す (BR-176)
- 閉じた会話や削除された会話、登録を解除したプロジェクトには届けない (BR-177)
- 会話の AI は、開発者が頼んだときだけ定期タスクを作り、変える (BR-178)

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| タスクの状態と操作の結果 | デシジョンテーブル | 状態機械: 状態は 3 つだが、操作ごとの結果は状態と操作の組み合わせで決まり、画面の出来事で移り変わらない |
| 時刻の規則から次の回を求める | なし | デシジョンテーブル: 規則の種類ごとに計算の仕方が 1 つに決まり、条件の組み合わせの表を作るほど分かれない。property テストで確かめる |
| 配達と管理の操作の順 | シーケンス, 不変条件 | 状態機械: 操作は 1 つの FIFO で順に処理され、部品の状態を持たない。順序と途中の失敗の扱いだけを決める |
| 新しい会話の作成と最初の指示の配達 | シーケンス | 状態機械: 配達の 1 回ごとに会話を作り、指示を届け、記録を残す順を決める。独立した進捗の状態を持たない |
| タスクの編集の欄 | 状態機械 | デシジョンテーブル: 入力の中身に加えて、保存の往復中か、ほかでタスクが変わったかで結果が変わり、状態が移り変わる |
| タスクの一覧・詳細・記録の表示 | なし | 状態機械: 保存したタスクと配達の記録から表示するだけで、画面の側で状態を持たない。読み込みと失敗の表示は既存の画面の決まりに従う |
| AI に渡すツール | 契約 | 状態機械: 呼び出しごとに結果を返し、タスクの状態はタスクの操作が扱う |
| 会話の時計と一覧の印 | デシジョンテーブル | 状態機械: 時計・ポップオーバー・シート・印を出すかと押した結果は、端末と結び付いた有効なタスクの件数で決まる。部品の状態は持たない |

## 状態機械

### 状態機械: タスクの編集の欄

状態: 表示, 編集中, 保存中, 失敗, 競合

「表示」は、欄の値が保存済みのタスクと同じ状態である。「編集中」は、欄の値が保存済みのタスクと違う状態で、検査に通らない値も含む。「競合」は、書き換えのあいだにほかでタスクが変わった状態である。

欄の文字を打つことは出来事の一覧に無いので、表の外のこの規則で決める。表示・編集中・失敗のあいだに欄の値を変えると、保存済みのタスクと同じなら 表示 へ、違えば 編集中 へ移り、失敗の文を消す。編集中は、欄の値が検査を通らないあいだ、その理由を欄の下に出す。保存中と競合のあいだは欄を操作できない。競合のあいだに「最新を読み込む」を押すと、欄の値を保存済みのタスクにし、表示 へ移る。新しいタスクを作る画面でも同じ表を使い、保存済みのタスクは初めの既定値とする。

| 状態 | 出来事 | 結果 |
| --- | --- | --- |
| 表示 | 開く | 表示 へ移る。保存済みのタスクの値を欄に入れる。新しいタスクでは初めの既定値を入れる |
| 編集中, 保存中, 失敗, 競合 | 開く | 起きない: 同じタスクの詳細を開いているあいだ、開く操作は届かない |
| * | 開き直す | そのまま。同じタスクの詳細を開き直しても、欄の値と状態を保つ |
| 表示, 編集中, 失敗, 競合, 保存中 | 閉じる | 起きない: 欄だけを閉じる操作は無く、別の画面へ移ると欄を閉じる |
| 表示, 編集中, 失敗, 競合 | ほかの画面へ移る | 欄を閉じる。書きかけの値は捨てる。保存中の要求は止めない |
| 保存中 | ほかの画面へ移る | 欄を閉じる。保存の要求は止めない |
| 表示, 編集中, 失敗, 競合, 保存中 | 履歴で戻る | 欄を閉じる。書きかけの値は捨てる。保存中の要求は止めない |
| 表示 | 要求を送る | 起きない: 変更が無いので「保存する」は押せない |
| 編集中 | 要求を送る | 検査に通らなければ そのまま (欄の下に理由を出す)。通って保存済みのタスクと違えば 保存中 へ移り、変えた項目だけを `expected_revision` 付きで送る。失敗の文を消す |
| 失敗 | 要求を送る | 「編集中 | 要求を送る」と同じ条件を満たせば 保存中 へ移り、欄の値で送り直す。満たさなければそのまま |
| 保存中, 競合 | 要求を送る | 起きない: 「保存する」は押せない |
| 保存中 | 応答が届く | 表示 へ移る。応答のタスクを保存済みの値にする。新しいタスクでは、作ったタスクの詳細を開く |
| 表示, 編集中, 失敗, 競合 | 応答が届く | 起きない: この状態では往復中の要求が無い |
| 保存中 | 失敗が届く | 409 で `details.reason` が `revision_mismatch` なら 競合 へ移り、「ほかでタスクが変わりました。最新を読み込んでから、もう一度編集してください。」を出す。それ以外は 失敗 へ移り、欄の値を保って応答の `message` を出す。つながらないときは「保存できませんでした。もう一度お試しください。」を出す |
| 表示, 編集中, 失敗, 競合 | 失敗が届く | 起きない: この状態では往復中の要求が無い |
| 表示 | 外から更新が届く | そのまま。保存済みのタスクと欄の値を新しい値にする |
| 編集中, 失敗 | 外から更新が届く | 競合 へ移る。保存済みのタスクを新しい値にし、欄の値は保つ |
| 保存中 | 外から更新が届く | そのまま。保存済みのタスクだけを新しい値にする |
| 競合 | 外から更新が届く | そのまま。保存済みのタスクを新しい値にする |
| * | 時間が過ぎる | そのまま。次の実行までの経過の表示だけを変える |
| * | 大きさが変わる | そのまま |
| * | 画面が隠れる | そのまま |
| * | 削除される | 詳細を閉じて一覧へ戻り、「定期タスクは削除されました」とお知らせを出す |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 同時実行・二重実行 | `concurrency.md`「いつ選ぶか」「よくある手段と考慮すべきこと」「検証の手順」 | 時刻の配達と開発者の操作 (編集・一時停止・再開・今すぐ実行・削除) が重なっても、二重に配達せず、削除したタスクを配達せず、変更を取りこぼさない。同じタスクの配達は前の配達から 60 秒空ける | 状態を 1 か所で決める (タスクの行)、すべての管理の操作と配達をランナーの 1 つの FIFO で直列にする、版 (`revision`) を条件にした更新、冪等な操作 (削除と終了したタスクの一括削除は同じ要求を繰り返しても行が重複して消えない)、単一飛行 (同じタスクの配達は 1 つだけ) | 確認と書き込みのあいだに別の操作が割り込まないこと。配達の途中でタスクが一時停止・削除・編集されたときの扱い。再起動のあとに遅れた回を 1 回だけ配達すること。60 秒の間隔のあいだの今すぐ実行と時刻の配達 | 条件: 時計を差し替えたランナーと本物の SQLite、Agent SDK の偽物で、1 つのタスクと 2 つのタスクを用意する。手順: `CI=1 vp test --run src/runner/modules/schedule/schedule-integration.test.ts src/runner/modules/schedule/domain/timing.test.ts src/runner/modules/schedule/domain/timing.prop.test.ts` を流す。合格の基準: (1) 時刻が来るのと同時に編集・一時停止・削除・再開をしても、配達は 1 回だけで、削除・一時停止したタスクは配達されない。(2) 今すぐ実行のあと、応答で返った新しい `revision` を付けて 60 秒以内にもう一度送ると、`delivery_interval` の 409 で断られ、配達は 1 回だけ。(3) 時刻の配達と今すぐ実行が重なっても、同じ回を二重に配達せず、記録の `seq` が重複しない。(4) ランナーの起動時に過ぎた回が 3 回あっても、配達は最新の 1 回だけ。(5) 削除を 2 回送ると 2 回目は 404、終了したタスクの一括削除を 2 回送ると 2 回目は 0 件で、行は重複して消えない |
| データ量・境界 | 未整備 (一般の手順で書く) | 配達の記録が増え続けても保存する量を抑え、画面が読む件数を抑える。指示と題名の長さの上限で保存する量を決める | 配達の記録は、タスクごとに最新 200 件・30 日分だけ残し、追記のたびに消す (最新の 1 件は必ず残す)。画面は新しい順に 20 件ずつ読む。題名は 120 文字、指示は 8,000 文字まで | 古い記録を消したことを画面に出す。消した記録は戻せない。保持の日数や件数を超えても最新の 1 件は残る。タスクを削除すると記録も消える | 条件: タスク 1 件に配達を 201 回と、`delivered_at` を 31 日前にした配達を 1 回、用意する。手順: `CI=1 vp test --run src/runner/modules/schedule/schedule-integration.test.ts src/server/modules/schedule/adapter/schedule-routes.test.ts` を流す。合格の基準: 201 回の配達のあと記録は 200 件で、最も古い 1 件が消え、最新の 1 件は残り、`historyPruned` が真になる。31 日前の配達は、ほかの記録が 30 日以内でも消え、最新の 1 件は残る。配達の記録の API は 20 件ずつ新しい順に返し、`hasMore` と `before` で続きを読める |
| 外部依存・障害 | 未整備 (一般の手順で書く) | ランナーの再起動、閉じた会話や消えた会話、登録を解除したプロジェクト、遠い未来の時刻でも、タスクを失わず、理由を画面で確かめられる | タスクの状態と次の回を SQLite に保存する。起動時に過ぎた回を 1 回だけ配達する。配達できないときは回を進めず理由を残し、タイマーの対象から外して、管理の操作・会話を開き直したとき・起動・別のタスクの時刻の配達のときに試す。2^31-1 ms を超える待ちは分けて仕掛け直す | 失敗の理由を利用者に見せる。配達できないあいだもタスクを残す。再起動のあとに同じ回を二重に配達しない。閉じた会話を勝手に開き直さない。配達できないタスクでタイマーがすぐに起き続けない。配達の途中で落ちたときに同じ回を配達し直さない (会話の作成・指示・記録・タスクの更新を 1 つの取引で行う) | 条件: 偽物の時計と本物の SQLite、Agent SDK の偽物で、(1) ランナーを起動し直す、(2) 配達先の会話を閉じる、(3) 配達先の会話を削除する、(4) プロジェクトの登録を解除する、(5) 次の回を 30 日後にする。手順: `CI=1 vp test --run src/runner/modules/schedule/schedule-integration.test.ts` を流す。合格の基準: (1) 再起動で過ぎた回が 1 回だけ配達され、次の回は規則から求め直される。(2)(3)(4) は配達せず、タスクは有効のまま理由が残り、タイマーがすぐに何度も起きない。会話を開き直すか、タスクを編集して保存するか、一時停止のタスクを再開するか、配達先が使えるようになったあとに今すぐ実行するか、起動し直すと配達される。(5) 30 日後の時刻でもタイマーがすぐに起きず、時刻になると配達される |
| アクセシビリティ | 未整備 (一般の手順で書く) | 管理画面と会話の時計を、キーボードと読み上げで確かめられる。スマホでは指で押せる大きさを確保する | 通常の部品のページ (ボタン・欄・タブ)、会話の見出しの時計のボタンとポップオーバー、スマホの 44px 以上のボタンとシート。読み上げ名に件数と状態を含める | 色だけで状態を伝えない。フォーカスを奪わない。保存中もフォーカスを保つ。欄に表示名と役割を付ける。時計の印は読み上げ名にタスクの件数を含める。スマホの下のタブの「定期タスク」の名前・高さ・現在のタブの示し方は `features/phone.md`「特性と検証」に従う | 条件: 定期タスクの一覧・詳細・記録の画面と、会話の時計のポップオーバーを PC とスマホで描く。手順: `CI=1 vp test --run src/front/pages/schedule/schedule-page.test.tsx src/front/phone/screens/ScheduleScreens.test.tsx src/front/components/conversation/ScheduleClock.test.tsx` を流す。合格の基準: Tab と Enter で一覧から詳細を開き、欄を編集して保存し、一時停止・再開・今すぐ実行・削除までキーだけで操作でき、時計のボタンの読み上げ名に件数が入り、Esc でポップオーバーとシートを閉じられ、スマホのボタンが 44px 以上ある |

当てはまらないと確認した特性:
- 性能: 定期タスクは 1 人の開発者が使う少数のタスクを扱い、一覧と記録の読み出しはインデックスで絞る。応答時間の目標値を設ける必要は無い。時刻の探索は cron でも 400 年を上限にして終わる
- セキュリティ: 外部からの入力や認証・権限を扱わない。定期タスクは開発者 1 人が自分の会話に届けるものだけで、AI のツールは既存の会話の種類の制限に従う

## 入出力と振る舞い

### この機能の前提

- AI に渡すツールの共通の決まり (入力の検査、`alwaysLoad`、会話 ID の取得、会話の種類ごとの制限) は `features/conversation.md`「AI に渡すツール」に従う
- 会話への指示の届け方 (届く前の指示、割り込み、`origin`、記録の形) は `features/conversation.md`「指示を届ける規則」と `features/runtime.md`「会話の記録の種類」に従う
- 新しい会話の作成と最初の指示の配達、照合、失敗のときの片付けは、`features/conversation-creation.md`「作成と配達の順」の規則を、worktree を作らない点で変えて使う。会話はプロジェクトのディレクトリで始め、`worktree_id` は空、`kind` は `chat`、最初の指示の `origin` は `schedule` とする
- 会話の記録の `origin` の分類と表示は `features/conversation.md`「会話に並べる行」、`features/agent.md`「切り替え先へ渡す発言」、`features/lessons.md` に従い、`schedule` を足す
- 完了かペンディングかマージ承認の会話への入力の扱いは `features/conversation-stage.md`「完了かペンディングかマージ承認の会話への開発者の入力」に従う。定期タスクの指示 (`origin` が `schedule`) を記録したときは、開発者の入力とは別に同じ工程の戻しを行う。ただし、PR の自動マージの記録があり開いている PR があるときは工程を戻さず、自動マージの記録も変えない
- 画面の URL、通常の部品のページ、見た目の決まりは `features/buffer-ui.md` に従う。一覧のカードと左のツリーの記号は `features/inbox.md`、スマホの画面は `features/phone.md` に従う
- 時刻は、ランナーが動く Mac のタイムゾーンで解釈し、画面にも Mac のタイムゾーンで出す。端末のタイムゾーンは使わない
- スケッチは `pc-schedule`、`pc-schedule--empty`、`pc-schedule--ended`、`pc-schedule-task`、`pc-schedule-task--records`、`pc-schedule-task--delete`、`pc-schedule-task--conflict`、`pc-schedule-task--unavailable`、`pc-schedule-new`、`pc-conv--schedule-clock`、`pc-home--schedule-mark`、`phone-schedule`、`phone-schedule--empty`、`phone-schedule-task`、`phone-schedule-task--records`、`phone-schedule-task--unavailable`、`phone-schedule-new`、`phone-chat--schedule-clock`、`phone-inbox--schedule-mark` である

### タスクの持ち方

| 項目 | 内容 |
| --- | --- |
| 題名 (`title`) | 前後の空白を除いて 1〜120 文字 (Unicode コードポイント)。改行と制御文字を含まない 1 行 |
| 指示 (`prompt`) | 前後の空白を除いて 1〜8,000 文字 (Unicode コードポイント)。改行を含んでよい。配達のたびにこの文を指示として届ける |
| 繰り返し (`timing`) | 6 種のどれか。形は「時刻の規則」に従う |
| 配達先 (`target`) | 3 種のどれか。形は「配達先」に従う |
| 状態 (`status`) | `active` (有効) / `paused` (一時停止) / `ended` (終了) |
| 次の回 (`next_run_at`) | 有効なタスクが次に配達する時刻 (Unix ミリ秒)。規則の次の回と、前の配達から 60 秒後の遅い方とする。一時停止と終了では空 |
| 版 (`revision`) | 1 から始まる整数。変更・配達・配達できなかったときの記録のたびに 1 増やす |
| 最後に配達した時刻 (`last_delivered_at`) | 最後に配達した (時刻の配達か今すぐ実行) 時刻。まだ無ければ空 |
| 最後の回 (`last_occurrence_at`) | 最後に配達した回の時刻。今すぐ実行では実行した時刻 |
| 最後に届けた会話 (`last_delivery_conversation_id`) | 最後に配達した会話。実行のたびに新しい会話を作るタスクで、最新の実行の会話を知るために使う |
| 最後の失敗 (`last_error`) | 配達できなかった理由。配達できたら空にする |
| 記録を消した印 (`history_pruned`) | 保持の上限で古い記録を消したことがあれば真 |
| 関わった会話 (`scheduled_task_involvements`) | その会話の AI が作ったか変えたタスクの会話。会話の時計と一覧の印で、その会話に結び付いたタスクを求めるのに使う |
| 作成と更新の時刻 (`created_at`、`updated_at`) | タスクを作った時刻と、最後に変えた時刻 |

- 削除の操作で、タスクと配達の記録を一緒に消す。会話と、すでに届けた指示は残す
- タスクの件数に上限は設けない

#### 時刻の規則

| 種類 | 値 | 受け付ける範囲 | 次の回の求め方 |
| --- | --- | --- | --- |
| `once` (1 回) | `at` (RFC 3339 の時刻。`Z` か `+09:00` のようなずれ付き) | 作る・変える・再開する時点より未来 | `at` の 1 回だけ。配達すると終了する |
| `every` (N 分ごと / N 時間ごと) | `amount` (1 以上の整数)、`unit` (`minutes` か `hours`) | 分は 1〜10080、時間は 1〜8760 | 作った時刻か間隔を変えた時刻を起点に、`amount × unit` ごとの時刻のうち、いまより後の最初の時刻。起点は遅れた配達で動かさない |
| `daily` (毎日) | `time` (`HH:mm`) | 00:00〜23:59 | 今日の `time` が今より後なら今日、そうでなければ明日の `time` |
| `weekly` (毎週) | `weekdays` (月曜 1〜日曜 7 の重複しない並び)、`time` | `weekdays` は 1 つ以上 | 今日を含めて、`weekdays` のいちばん近い曜日の `time` のうち今より後の最初の時刻 |
| `monthly` (毎月) | `day` (1〜31)、`time` | `day` は 1〜31 | 今月の `day` 日の `time` が今より後なら今月、そうでなければ来月。その月に `day` が無いときは月末の日に配達する |
| `cron` | `expression` (5 項目: 分 時 日 月 曜日) | 5 項目の Vixie cron。`*`、値、範囲 (`a-b`)、間隔 (`*/n`、`a-b/n`)、カンマ区切り。日曜は 0 か 7。名前・マクロ・秒の欄・`値/間隔` は受け付けない | 今より後で初めて `expression` に合うローカル時刻。日の欄と曜日の欄の両方が制限されているときはどちらかに合えばよく、どちらかが `*` で始まるときは両方に合わせる。探索は 400 年を上限にし、見つからなければ受け付けない |

- ローカル時刻は Mac のタイムゾーンで解釈する。夏時間などで存在しないローカル時刻は飛ばし、重なるローカル時刻は早い方の時刻を使う
- `once` の `at` は、AI のツールと API では RFC 3339 の時刻 (ずれ付き) で受け取り、画面では日付 (`YYYY-MM-DD`) と時刻 (`HH:mm`) の欄で受けて Mac のタイムゾーンの時刻にする
- `cron` の式は前後の空白を除き、間の空白を 1 つにまとめて保存する
- 規則の最後の回を配達したら (1 回のタスクや、次に合う時刻が無い cron など)、状態を `ended` にする
- 規則から次の回を求める処理は入出力を持たない関数に置き、property テストで「求めた次の回は必ず渡した時刻より後で、規則に合う」「同じ入力からは同じ結果を返す」ことを確かめる

#### 配達先

| 種類 | 値 | 配達の仕方 | 使える条件 |
| --- | --- | --- | --- |
| `conversation` (既存の会話) | `conversation_id` | その会話に指示を届ける | 会話が残っていて、閉じておらず、スレッドでない。プロジェクトの登録が解除されていない |
| `new_once` (最初の実行で 1 つ作って使い回す) | `project_id` | 最初の配達でプロジェクトのディレクトリに会話を 1 つ作り、その会話に届ける。以後はその会話に届ける。作った会話の ID をタスクに覚える | プロジェクトが登録されている |
| `new` (実行のたびに新しく作る) | `project_id` | 配達のたびにプロジェクトのディレクトリに新しい会話を作り、その会話に届ける | プロジェクトが登録されている |

- 新しい会話は、`kind` を `chat`、`cwd` をプロジェクトのディレクトリ、`worktree_id` を空にする。エージェント、接続先、モデル、許可の扱いは、作成時点の通常の新規会話と同じ規則 (プロジェクトの設定) で決める
- 新しい会話の題名は、`new_once` と `new` のどちらもタスクの題名にする。`new` では配達した日時を添えて `<題名> · <YYYY-MM-DD HH:mm>` にする。最初の指示からの仮の題名と要約は行わない
- 会話を選んで作る・変えるときは、閉じていない `chat` の会話から選ぶ。画面はプロジェクトを選んでから、そのプロジェクトの閉じていない会話を並べる。スレッドは選べない
- `new_once` で作った会話を削除したあとは、`conversation` と同じに「会話が見つかりません」として配達しない。別の会話を作り直さない
- 配達先を変えると、それまでの `new_once` の対応付けは捨てる。`new_once` から `new_once` に変えて同じプロジェクトを選び直したときは、次の配達で新しい会話を作る
- 配達先の状態は詳細に出す。会話が閉じている、会話が無い、プロジェクトの登録が解除されている、`new_once` でまだ会話を作っていない (「まだ会話を作っていません」) の 4 つである

決定: 新しい会話はプロジェクトのディレクトリで始める
理由: worktree は会話を閉じたときの条件で消えるとは限らず、配達のたびに作ると溜まる。プロジェクトのディレクトリなら通常の会話と同じで、開発者が後から worktree を作れる
採らなかった案: AI が作る会話と同じく新しい worktree を作る (実行のたびに worktree が増え、片付ける操作が要る)

#### タスクの状態と操作の結果

| 状態 | 操作 | 結果 |
| --- | --- | --- |
| `active` | 時刻が来る (配達) | 配達する。次の回があれば `active` のまま `next_run_at` と `revision` を進め、無ければ `ended` にして `next_run_at` を空にする |
| `active` | 今すぐ実行 | 配達する。状態は変えない (1 回のタスクも、次の回が来るまで `active` のまま)。次の回が前の配達から 60 秒以内に来るときは `next_run_at` を `last_delivered_at + 60 秒` にし、それ以外は `next_run_at` を変えない。`last_delivery_conversation_id`、`last_delivered_at`、`last_occurrence_at`、`revision` を進める |
| `active` | 一時停止 | `paused` へ移り、`next_run_at` を空にする。`revision` を進める |
| `active` | 再開 | 409: すでに有効である |
| `active` | 時刻を変える | 新しい規則で次の回を求めて `next_run_at` にする。次の回が求められなければ 400。`revision` を進める |
| `active` | 時刻以外を変える | 題名・指示・配達先を変える。`next_run_at` は変えない。`revision` を進める |
| `active` | 削除 | タスクと配達の記録を消す。会話と届けた指示は残す |
| `paused` | 時刻が来る | 起きない: `next_run_at` が無く、時刻の配達をしない |
| `paused` | 今すぐ実行 | 配達する。状態は `paused` のまま。`last_delivery_conversation_id`、`last_delivered_at`、`last_occurrence_at`、`revision` を進める |
| `paused` | 一時停止 | 409: すでに一時停止している |
| `paused` | 再開 | `active` へ移る。`last_error` があるときは `next_run_at` を今にし、FIFO の続きで配達をもう一度試す。`last_error` が無いときは、新しい規則で次の回を求める。次の回が求められなければ 409 (「次に実行する時刻がありません。時刻を変えてから再開してください。」) |
| `paused` | 時刻を変える | 新しい規則を保存する。状態は `paused` のまま、`next_run_at` は空のまま。次の回が求められなければ 400 |
| `paused` | 時刻以外を変える | 変える。状態と `next_run_at` は変えない。`revision` を進める |
| `paused` | 削除 | タスクと配達の記録を消す |
| `ended` | 時刻が来る | 起きない: 終了したタスクは配達しない |
| `ended` | 今すぐ実行 | 配達する。状態は `ended` のまま。`last_delivery_conversation_id`、`last_delivered_at`、`last_occurrence_at`、`revision` を進める |
| `ended` | 一時停止 | 409: 終了したタスクは一時停止できない |
| `ended` | 再開 | 409: 終了したタスクは再開できない。時刻を変えると有効に戻る |
| `ended` | 時刻を変える | 新しい規則で次の回が求められれば `active` へ移り、`next_run_at` を入れる。求められなければ 400 |
| `ended` | 時刻以外を変える | 変える。状態は `ended` のまま。`revision` を進める |
| `ended` | 削除 | タスクと配達の記録を消す |

- 変更と削除の API は `expected_revision` を受け取り、保存済みの `revision` と合わなければ 409 を返して何も書かない。AI のツールでは省略できる
- 終了したタスクを消す操作は、状態が `ended` のタスクと配達の記録をすべて消す。有効と一時停止のタスクは残す。終了したタスクが無ければ何も書かず、0 件を返す
- 状態の移り変わりは「タスクの状態と操作の結果」の表で決め、入出力を持たない関数に置く

### 配達と管理の操作の順

1. ランナーは、起動したときと、次に配達する時刻になったときに、有効なタスクで `next_run_at` が今以前のものを、`next_run_at` の古い順に 1 つずつ処理する。管理の操作 (作る・変える・一時停止・再開・今すぐ実行・削除・終了したタスクを消す)、会話を開き直したときの再試行、配達は、同じ 1 つの列 (FIFO) で順に処理する
2. 処理を始めるときにタスクを読み直し、有効のままか確かめる。削除・一時停止・終了されたタスクや、`next_run_at` が変わったタスクは配達しない
3. 最後の配達から 60 秒たっていなければ、時刻の配達は配達せず、`last_delivered_at + 60 秒` の時刻にタイマーを仕掛け直す。今すぐ実行は 409 で断る
4. 配達先を確かめる。配達できないとき (会話が閉じている・無い・プロジェクトの登録が解除されている) は、配達せず、`last_error` に理由を残し、`next_run_at` を進めず、状態も変えない。`revision` を進め、`schedule_changed` を配る。このタスクはタイマーの対象から外し、次の管理の操作・会話を開き直したとき・起動・別のタスクの時刻の配達のときに、もう一度試す
5. 配達先が `new_once` で会話がまだ無いとき、または `new` のときは、新しい会話を作る。題名と作業場所は「配達先」に従う。1 つの取引で、会話の行、最初の指示の `user_message` (`origin` は `schedule`)、配達の記録を書く。同じ取引でタスクの `last_delivery_conversation_id`、`last_delivered_at`、`last_occurrence_at`、`next_run_at`、状態、`revision` を更新し、`last_error` を空にする。`new_once` のときは `target_conversation_id` も書く。作った会話の AI には、最初の指示を送って作業を始めさせる
6. 既存の会話 (または `new_once` で作った会話) への配達は、開発者の指示と同じ規則で受け付ける (`features/conversation.md`「指示を届ける規則」)。割り込みはしない。会話が `idle`・`stopped`・`failed`・`usage_limited` ならすぐに届けて AI の番を始め、`working`・`waiting_answer`・`waiting_permission` なら届く前の指示に預ける。預けるときは `queued_instructions` に `origin` `schedule` と `delivery_context` の `schedule` (`task_id`、`title`、`occurrence_at`) を入れる。`schedule` の届く前の指示は開発者の「届く前の指示」に混ぜず、一覧にも出さず、編集と取り消しの対象にしない。指示の受け付け、配達の記録、タスクの更新 (`last_delivery_conversation_id`、`last_delivered_at`、`last_occurrence_at`、`next_run_at`、状態、`last_error` を空にする、`revision`) を 1 つの取引で行う
7. 指示の文は、`定期タスク「<題名>」(id: <タスクの id>) から届いた指示です。次の指示を実行してください。` に 1 行空けて指示 (`prompt`) を続けた文にする。記録の `user_message` の `payload` には、`schedule` (`task_id`、`title`、`occurrence_at` (Unix ミリ秒)) を入れる。この `user_message` を記録したときは、完了かペンディングの会話を応答に、マージ承認の会話を実装に戻す。ただし、PR の自動マージの記録があり開いている PR があるときは戻さない
8. 配達の記録を `scheduled_task_deliveries` に足し、そのたびに保持の上限で古い記録を消す。消したら `history_pruned` を真にする。記録の `prompt` は配達した時点の指示の写しにし、あとでタスクの指示を変えても書き換えない
9. 時刻の配達では、次の回を規則から求める。遅れた配達でも規則の時刻から求め、配達した時刻から数え直さない。次の回が無ければ `ended` にして `next_run_at` を空にする。次の回が前の配達から 60 秒より前に来るときは、`next_run_at` を `delivered_at + 60 秒` にする (規則の起点は動かさない)
10. 今すぐ実行は、配達の記録の `occurrence_at` に実行した時刻を入れ、状態を変えない。次の回が前の配達から 60 秒以内に来るときだけ `next_run_at` を `delivered_at + 60 秒` にする。`new_once` でまだ会話を作っていないタスクは、この実行で会話を作って対応付ける
11. 変更を `schedule_changed` で配る。新しい会話を作ったときと指示を届けたときは、既存の配信 (会話・一覧) でも知らせる

- タイマーは、有効なタスクのうち `last_error` が空のものの `next_run_at` のうち最も早い時刻に合わせる。待ちが 2^31-1 ms (約 24.8 日) を超えるときは 2^31-1 ms で切り、起きたら残りの待ちで仕掛け直す (`DESIGN.md`「既知の制約」)
- 時刻の配達で、前の回より遅れて起きたとき (起動のあとなど) は、規則に合う回のうち、今以前の最新の 1 回だけを配達する。過ぎた回をまとめて届けない
- 会話を開き直したときは、画面のサーバーがランナーの口 `POST /schedule/retry` にその会話の ID を渡し、ランナーはその会話を配達先とする、`last_error` がある有効なタスクを FIFO でもう一度試す
- 管理の操作 (変える・再開・今すぐ実行) のあとも、そのタスクが `last_error` を持ち有効で `next_run_at` が今以前なら、FIFO の続きで配達をもう一度試す。配達先が使えないままなら、ふたたび `last_error` を記録する
- 配達の途中で失敗したとき (会話の作成や書き込みの失敗) は、取引を巻き戻し、タスクは配達前のまま残す。`last_error` に理由を残し、`revision` を進め、`schedule_changed` を配る。次の管理の操作・会話を開き直したとき・起動・別のタスクの時刻の配達のときに、もう一度試す
- 削除したタスクの、すでに届く前の指示に残っている指示は取り消さない。届いた指示は、そのまま会話に残る

#### 不変条件

次の約束を守る。崩れうる操作と、守る場所を並べる。

- 1 つのタスクの管理の操作と配達は、1 つの列で順に処理する: ランナーの `schedule` のサービスがすべての書き込みを同じ列に通す
- 同じタスクの配達は前の配達から 60 秒以上空く: 配達の前に `last_delivered_at` と今の時刻を比べ、`next_run_at` にも 60 秒の間隔を反映する
- 削除・一時停止・終了したタスクは配達しない: 配達の直前にタスクを読み直し、状態と `next_run_at` を確かめる
- 配達の記録とタスクの更新は同じ取引で書く: 会話の作成または指示の受け付けと同じ取引で、記録の追加とタスクの更新を行う
- 記録の `seq` は保存の順に増え、重複しない: `scheduled_task_deliveries` の連番の主キーで守る
- タスクの版は書き込みのたびに増える: 更新は `revision` を条件にし、古い版からの変更を断る

#### 新しい会話の作成と最初の指示の配達

`new_once` で会話がまだ無いときと、`new` のときの配達は、次の順で行う。

1. プロジェクトが登録されていることを確かめる。解除されていれば配達しない
2. タスクの状態が有効・一時停止・終了のどれかと、`expected_revision` (今すぐ実行のとき) を確かめる
3. 新しい会話の ID (ULID) を決める。題名は「配達先」に従う
4. 1 つの取引で、会話の行 (`kind` は `chat`、`cwd` はプロジェクトのディレクトリ、`worktree_id` は空、`agent` と `api_provider` はプロジェクトの設定から決める)、最初の指示の `user_message` (`origin` は `schedule`、`payload` に `schedule` を入れる)、配達の記録、タスクの更新 (`new_once` の `target_conversation_id`、`last_delivery_conversation_id`、`last_delivered_at`、`last_occurrence_at`、`next_run_at`、状態、`revision`) を書く
5. 取引を確定したあとに、新しい会話の AI に最初の指示を送って作業を始めさせる。会話の詳細と一覧の更新を知らせる

- 取引の途中で失敗したら、会話も記録も残さず、タスクは配達前のままにする。`last_error` に理由を残す
- `new_once` の会話を作ったあとに、その会話を閉じたり削除したりしたときは、次の配達で新しい会話を作らず、配達できない理由を残す

### タスクの管理画面 (PC とスマホ)

画面は、通常の部品のページとして作る (`features/buffer-ui.md`「ウィンドウの作り分け」)。ボタンと欄は Tab で移り、Enter と Space で押す。入力欄には `data-1p-ignore=""` を付ける。

#### 左のツリー (PC)

左のツリーの下部の固定の部分に、アイコン付きの「定期タスク」を「改善案」の下、「統計」「設定」「ヘルプ」の行の上に置く。アイコンは `NfIcon` の `clock` (U+EA82) で、読み上げ名は「定期タスク」とする。開く画面は `/schedule` で、ほかの画面と同じく操作中の分割ウィンドウに開く。件数は出さない。

#### PC の一覧 (`/schedule`)

- 見出しは「定期タスク」とする。上部に、状態の絞り込み (すべて / 有効 / 一時停止 / 終了。既定は有効)、検索の欄、新しいタスクを作る「新しい定期タスク」のボタンを置く。終了したタスクが 1 件以上あるときは「終了したタスクを消す」のボタンも置く
- 検索は、題名と指示の部分一致で、英字の大文字と小文字を区別しない。前後の空白を除いて比べる。空なら絞り込まない
- 一覧は、絞り込みと検索に合うタスクを、有効なタスクは次の回の早い順、一時停止と終了は更新の新しい順に並べる。各行は 2 段で、1 段目に題名、2 段目に状態と頻度と次に実行する時刻を出す。例は `有効 · 毎日 09:00 · 次 12/28 09:00 (あと 2 時間)`、`一時停止 · 15 分ごと`、`終了 · 1 回 · 2026-12-27 09:00` である。配達できない理由があるときは、2 段目の後ろに wait の色で `配達できません: <理由>` を出す
- 頻度の文は、1 回が `1 回`、間隔が `15 分ごと` か `2 時間ごと`、毎日が `毎日 09:00`、毎週が `毎週 月・水・金 09:00`、毎月が `毎月 15 日 09:00`、cron が `cron 0 9 * * 1-5` とする。曜日は月・火・水・木・金・土・日で書く
- 次に実行する時刻は、`next_run_at` を Mac のタイムゾーンで `M/D HH:mm` と `(あと <経過>)` で出す。経過は端末の時計で計算し、30 秒ごとに計算し直す。年をまたぐときは `YYYY/M/D HH:mm` とする。`next_run_at` が今以前で `last_error` が無いときは、経過の代わりに「配達待ち」と出す
- 行はボタンにし、Enter かクリックでそのタスクの詳細 (`/schedule/<id>`) を同じ分割ウィンドウで開く
- 題名と 2 段目の文は、幅を超える分を末尾を `…` で切る。120 文字の題名、長い頻度の文 (cron の式)、長い失敗の理由でも、行の高さは 2 段のままにする
- 該当するタスクが無いときは「定期タスクはありません」と出し、絞り込み中は「条件に合う定期タスクはありません」と出す。「新しい定期タスク」のボタンは残す
- 「終了したタスクを消す」を押すと、ページの中に確認の文と「はい (y)」「いいえ (n)」のボタンを出す。フォーカスは「いいえ (n)」に置き、`y` と `n` でも答えられるようにする。成功したら「終了したタスクを <件数> 件消しました」とお知らせを出す
- 読み込み中は Skeleton を出し、失敗したら「定期タスクを読み込めませんでした。」と「再読み込み」を出す。配信の `schedule_changed` を受けたら読み直す。読み込み中から一覧に変わるときも、見出しと絞り込みの欄の位置は動かさない
- 終了したタスクの日時は、一覧の 2 段目に `終了 · 1 回 · 2026-12-27 09:00` の形で出す (`next_run_at` が空でも、1 回のタスクは `timing.at` の日時を出す)

#### PC の詳細 (`/schedule/<id>`)

- 見出しにタスクの題名と「一覧へ戻る」のボタンを置く。存在しないタスクの URL を開いたときは「定期タスクが見つかりません。」と「一覧へ戻る」を出す。タブ「ルール」と「記録」を置き、既定はルールとする。URL はルールが `/schedule/<id>`、記録が `/schedule/<id>?tab=records` とする。タブはボタンで、Tab で移って Enter と Space で切り替え、フォーカスがあるとき ← / → でも切り替える
- ルールのタブの先頭に、一時停止中か終了なら状態の文 (「一時停止中」「終了」) を出し、配達できない理由があれば wait の色で `配達できません: <理由>` を出す
- 欄は次のとおりとする。欄の値は、書き換えるまで保存済みのタスクの値を出す

| 欄 | 形と決まり |
| --- | --- |
| 定期タスクの名前 | 1 行の入力欄。1〜120 文字 |
| 指示 | 複数行の入力欄。1〜8,000 文字 |
| 配達先 | 選択欄。既存の会話 / 最初の実行で会話を作り、使い回す / 実行のたびに新しい会話を作る。既存の会話から別の種類に変えるときは、確認を挟まずに種類を変える |
| プロジェクト | 配達先の種類を問わず出す。既存の会話では選ぶ会話があるプロジェクト、新しい会話では作るプロジェクトを、登録中のプロジェクトから選ぶ |
| 会話 | 既存の会話の配達先のときだけ出す。選んだプロジェクトの閉じていない `chat` の会話から選ぶ |
| 実行時刻 | 規則の種類の選択欄 (1 回 / N 分ごと / N 時間ごと / 毎日 / 毎週 / 毎月 / cron) と、種類ごとの欄。種類を変えると、その種類の初めの値 (1 回は今から 1 時間後、間隔は 15 分、毎日と毎週と毎月は 09:00、毎週は月〜金、毎月は 1 日、cron は `0 9 * * *`) を入れる。N 分ごとと N 時間ごとの切り替えでは数値を保つ |

- 種類ごとの欄は、1 回が日付 (`YYYY-MM-DD`) と時刻 (`HH:mm`)、N 分ごとと N 時間ごとが数値と単位の選択 (分 / 時間)、毎日が時刻 (`HH:mm`)、毎週が曜日のチェック (月〜日、1 つ以上) と時刻、毎月が日 (1〜31) と時刻、cron が 5 項目の式とする
- 実行時刻の欄の下に「時刻は Mac のタイムゾーン (<名前>) で解釈します。」と出す
- 配達先の欄の下に、配達先の状態を出す。既存の会話なら会話の題名と「開いています」「閉じています」「見つかりません」のどれか、新しい会話ならプロジェクト名、`new_once` で作った会話があれば「作った会話へ　<題名>」(開けるときはリンク、閉じているか無いときは無効)、まだ無ければ「まだ会話を作っていません」とする
- 書き換えると「保存する」と「変更を取り消す」を出す。「保存する」は、変更があり、すべての欄が検査に通るときだけ押せる。保存は変えた項目だけを `expected_revision` 付きで送る。成功したら応答のタスクを表示し、失敗したら理由を出す
- 欄は 1 行の入力欄と選択欄では Enter で保存せず、Tab で次の欄へ移る。指示の複数行の欄では Enter は改行になる。保存は「保存する」のボタンと、欄の外で Enter を押したときだけ行う。日本語入力の変換中の Enter は変換の確定に使い、保存しない
- ほかでタスクが変わったとき (配達で次の回が変わったときを含む) は、欄を止めて「ほかでタスクが変わりました。最新を読み込んでから、もう一度編集してください。」と「最新を読み込む」のボタンを出す。押すと保存済みの値を読み直して表示に戻る
- 操作として「一時停止」 (有効なとき) か「再開」 (一時停止のとき)、「今すぐ実行」、「削除する」を置く。書き換えの途中 (表示でないとき) は押せず、「保存するか変更を取り消してから操作してください」と出す
- 「今すぐ実行」は、前の配達から 60 秒たっていないとき、配達先が閉じている・無い・プロジェクトの登録が解除されているときに押せない。理由と、60 秒のときは次に実行できる時刻 (`HH:mm:ss`) を出す。押して失敗したら、理由を出す
- 「再開」は、次に実行する時刻が無いとき (過ぎた 1 回や、次に合う時刻が無い cron) に押せない。理由を出す。ただし `last_error` があるときは押せ、配達をもう一度試す
- 「削除する」を押すと、PC ではページの中に確認の文と「はい (y)」「いいえ (n)」のボタンを出す。フォーカスは「いいえ (n)」に置く。成功したら一覧へ戻り、「定期タスクを削除しました」とお知らせを出す。失敗したらタスクを開いたまま理由を出す
- 長い題名と長い指示は折り返し、ページは縦にスクロールする。主のウィンドウの幅が 640px より狭いときも、欄とボタンは 1 列のまま画面の幅に収める

#### PC の記録のタブ

- 新しい順に 20 件ずつ読む。各記録は、回の時刻 (Mac のタイムゾーンで `YYYY-MM-DD HH:mm`。今すぐ実行では実行した時刻)、届けた会話を開くボタン、保存した指示の文を出す。会話が残っていて開けるときはボタンに会話の題名を出し、開けないときはボタンを無効にして「会話が見つかりません」「会話を開けません」のように理由を添える
- 指示が 3 行を超えるときは先頭 3 行だけを出し、「全文を表示」で全体を出す
- 「さらに読み込む」で次の 20 件を足す。続きが無ければボタンを出さない
- 記録が 0 件なら「配達の記録はまだありません」を出す。読み込み中は Skeleton を出し、失敗したら理由と「再読み込み」を出す。前に読めた記録があるときは残して、失敗の文を添える
- いちばん最後のページまで読み、`history_pruned` が真のときは「古い配達の記録は消えました (タスクごとに最新 200 件・30 日分を残します)」と出す
- 新しい配達が届いたら (配信の `schedule_changed`)、最新のページを読み直す。ほかのタスクや表示に移ったあとに遅れて届いた応答は、今の表示に使わない

#### 新しい定期タスク (`/schedule/new`)

- 詳細と同じ欄と操作 (「作成する」「やめる」) を使う。初めの値は、題名と指示は空、配達先は「最初の実行で会話を作り、使い回す」、プロジェクトは会話の画面から開いたときはその会話のプロジェクトで、そうでなければツリーの先頭のプロジェクト、実行時刻は 1 回で今から 1 時間後の時刻 (秒は 0) とする
- 登録中のプロジェクトが無いときは「プロジェクトがありません。先にプロジェクトを登録してください。」と出し、新しい会話の配達先を選べない。既存の会話の配達先も選べない
- 「作成する」は、欄が検査に通るときだけ押せる。成功したら作ったタスクの詳細 (`/schedule/<id>`) を開く。失敗したら理由を出して欄の値を保つ
- 「やめる」は一覧へ戻る

#### 会話の見出しの時計と一覧の印 (PC)

- 会話の画面の見出しの右端に、その会話に結び付いた有効な定期タスクが 1 件以上あるときだけ、時計のアイコンだけのボタンを出す。読み上げ名は「定期タスク <件数> 件」とする
- ボタンを押したときの結果は、端末と結び付いた有効なタスクの件数で決める。

| 端末 | 有効なタスクの件数 | 結果 |
| --- | --- | --- |
| PC | 0 | 時計を出さない |
| PC | 1 | そのタスクの詳細 (`/schedule/<id>`) を同じ分割ウィンドウで開く |
| PC | 2 以上 | ボタンの下にポップオーバーを出し、結び付いた有効なタスクを次の回の早い順に並べる |
| スマホ | 0 | 時計を出さない |
| スマホ | 1 以上 | 下から「定期タスク」のシートを出し、結び付いた有効なタスクを次の回の早い順に並べる |

- ポップオーバーとシートの各行は題名と `頻度 · 次 <時刻>` を出し、選ぶとそのタスクの詳細を開く。PC のポップオーバーは Esc か外を押すと閉じ、フォーカスをボタンに戻す。スマホのシートは行を押すと閉じて詳細を開く
- 一覧のカードで、閉じていない会話に結び付いた有効な定期タスクがあるとき、補足の行の右端 (経過の左) に時計のアイコン (`NfIcon` の `clock`、muted) を出す。読み上げ名は「定期タスク <件数> 件」とする
- カードの時計の印にマウスを乗せるかフォーカスすると、結び付いた有効なタスクを次の回の早い順に最大 2 件、題名と `頻度 · 次 <時刻>` で吹き出しに出す。3 件以上あるときは 2 件のあとに「ほか <件数> 件」と出す
- 閉じた会話のカードには印を出さない
- 会話に結び付いたタスクとは、次のどれかである。配達先がその会話のタスク (`conversation` と、`new_once` で作った会話)、最後に配達した会話がその会話のタスク (`new` の最新の実行)、その会話の AI が作ったか変えたタスク (`scheduled_task_involvements`)

#### スマホ

- URL は、一覧が `/schedule`、新しいタスクが `/schedule/new`、詳細のルールが `/schedule/<id>`、詳細の記録が `/schedule/<id>?tab=records` とする。一覧はタブの画面なので、下のタブから開くときは履歴を積まずに URL を置き換える。それ以外の画面を開くときは履歴に積む
- 下のタブの「定期タスク」から一覧を開く (`features/phone.md`「画面と URL」参照)。定期タスクの一覧はタブの画面として下のタブと状況の行を出し、上の帯に「戻る」を出さない。詳細の削除が成功したときの戻りと、詳細を開いているあいだに削除されたとき・見つからないとき・読み込みに失敗したときの「一覧へ戻る」は、積んだ画面を戻って一覧のタブの画面に着く
- 一覧は、上の帯の題名を「定期タスク」にし、右に「新規」のボタンを置く。下に状態の絞り込み (すべて / 有効 / 一時停止 / 終了。既定は有効) と検索の欄を置き、行は PC と同じ内容でタップすると詳細を開く。行の高さは 48px 以上とする
- 詳細は、上の帯に「戻る」と題名「定期タスク」を置く。「ルール」と「記録」の切り替え (高さ 44px 以上) を置く。ルールは PC と同じ欄と種類ごとの欄を 1 列に並べ、下に「保存する」「変更を取り消す」と操作の行 (一時停止 / 再開、今すぐ実行、削除する) を置く。欄の文字は 16px 以上にする
- 削除は、PC と違って確認を挟まずにすぐ実行し (P6)、成功したら積んだ画面を戻って一覧のタブの画面に着いてお知らせを出す
- 記録は、PC と同じ内容を 1 列に並べ、「さらに読み込む」で続きを足す
- 会話の画面の上の帯に、その会話に結び付いた有効な定期タスクがあるときだけ、時計のアイコンのボタン (44px 以上、読み上げ名「定期タスク <件数> 件」) を「…」の左に出す。押すと下から「定期タスク」のシートを開く。1 件でも一覧のシートを出し、行を押すとシートを閉じてそのタスクの詳細を開く
- 一覧の行で、閉じていない会話に結び付いた有効な定期タスクがあるとき、題名の行の右 (経過の左) に時計のアイコン (muted、読み上げ名「定期タスク <件数> 件」) を出す

### AI に渡すツール

`chat` の主の AI にだけ、次の 4 つのツールを渡す。スレッドには渡さず、呼び出されても断る (「この会話では定期タスクを扱えません。開発者が始めた会話で使ってください。」)。サブエージェントからの呼び出しも断る。どれも `alwaysLoad` を真にし、呼び出しのたびに開発者に許可を求めない (`autoAllow` を真にする)。Codex では、計画と履歴のツールと同じく `mantra_timeline` から使えるようにする (`features/agent.md`「Codex で計画のツールを渡す」)。`dynamicTools` と `mantra_import` には入れない。

会話の AI に渡す機能の案内の文 (定期タスクの説明と 4 つのツールの使い方) は `features/app-guide.md`「AI への追加の指示」に従う。

ツールの説明で、開発者が頼んだときだけ作る・変えることを伝える。定期タスクとして届いた指示の続きで、そのタスクを一時停止・削除・変更することは、開発者が頼んだとみなす (届いた指示の文にタスクの id が入っている)。

#### タスクの表し方 (ツールの戻り)

```json
{
  "id": "01J...",
  "title": "デプロイ確認",
  "prompt": "デプロイの状態を確認してください。",
  "timing": { "kind": "daily", "time": "09:00" },
  "target": { "kind": "conversation", "conversation_id": "01J..." },
  "status": "active",
  "next_run_at": "2026-12-28T09:00:00+09:00",
  "next_run_local": "2026-12-28 09:00",
  "revision": 3,
  "updated_at": "2026-12-27T17:30:00+09:00",
  "last_delivery": {
    "occurrence_at": "2026-12-27T09:00:00+09:00",
    "delivered_at": "2026-12-27T09:00:01+09:00",
    "conversation_id": "01J..."
  }
}
```

- `next_run_at` と `next_run_local` は、有効なタスクで無ければ `null` にする。`last_delivery` は、まだ配達が無ければ `null` にし、配達があれば一時停止と終了のタスクでも入れる
- `target` は、`conversation` が `{ "kind": "conversation", "conversation_id": "..." }`、`new_once` が `{ "kind": "new_once", "project_id": "...", "conversation_id": "..." }` (まだ作っていなければ `conversation_id` は無し)、`new` が `{ "kind": "new", "project_id": "..." }` とする

#### 入力と戻り

| 名前 | 引数 | 戻り | 主な失敗 |
| --- | --- | --- | --- |
| `schedule_create` | `title` (1〜120 文字、1 行)、`prompt` (1〜8,000 文字)、`timing`、`target` | 作ったタスクの JSON (`text` に 1 つの JSON) | 題名か指示が空・長すぎる・改行を含む、時刻の規則が受け付けられない、配達先が使えない、次の回が求められない |
| `schedule_list` | `active?` (真偽)、`limit?` (1〜500、既定 100)、`offset?` (0 以上、既定 0) | `{ items, total, limit, offset }` | 件数や位置が範囲の外 |
| `schedule_view` | `id` | タスクの JSON | タスクが見つからない |
| `schedule_edit` | `id`、`action` (`update` か `delete`)、`title?`、`prompt?`、`timing?`、`target?`、`active?`、`expected_revision?` | 更新後はタスクの JSON、削除は `{ id, deleted: true }` | タスクが見つからない、変える項目が無い、`delete` に変える項目を付けた、版が合わない、状態に合わない操作、時刻が受け付けられない |

- `timing` は、`{ kind: "once", at }` (RFC 3339 の時刻。ずれ付き)、`{ kind: "every", amount, unit }` (`unit` は `minutes` か `hours`)、`{ kind: "daily", time }`、`{ kind: "weekly", weekdays, time }` (`weekdays` は月曜 1〜日曜 7 の並び)、`{ kind: "monthly", day, time }`、`{ kind: "cron", expression }` のどれかとする
- `target` は、`{ kind: "this_conversation" }`、`{ kind: "new_once" }`、`{ kind: "new" }` のどれかとする。`this_conversation` は呼び出した会話に届ける。`new_once` と `new` は、呼び出した会話のプロジェクトに会話を作る。会話 ID やプロジェクトの ID は引数で受け取らない
- `schedule_edit` の `update` は、変える項目を 1 つ以上受け取る。省略した項目は変えない。`active` が偽なら一時停止し、真なら再開する。`timing` を変えると次の回を求め直し、終了したタスクは有効に戻る。`timing` と `active` を同時に受け取ったときは、`timing` を先に当て、終了したタスクで `active` が真なら、新しい時刻で有効に戻す
- `schedule_edit` の `expected_revision` を付けたときは、保存済みの `revision` と合わなければ何も書かず、版が合わないことを返す
- AI のツールで作ったか変えたときは、呼び出した会話を関わった会話 (`scheduled_task_involvements`) に足す。開発者が画面から作ったか変えたときは足さない
- `schedule_list` は、有効なタスクを次の回の早い順に並べ、続けて一時停止と終了のタスクを更新の新しい順に並べる。`active` が真なら有効だけ、偽なら一時停止と終了だけを返す
- 入力の誤りは、`isError` を真にし、何が合わないかと次にできることを日本語の 1〜2 文で返す。例は「次に実行する時刻がありません。時刻を変えてから再開してください。」「ほかでタスクが変わっています。schedule_view で読み直してから、もう一度お願いします。」である

### 配信と更新

- ランナーは、タスクの作成・変更・一時停止・再開・今すぐ実行・削除・終了したタスクの削除・配達・配達できなかったときの記録のあとに、知らせ `schedule` を出す (`features/runtime.md`「ランナーからの知らせ」)。画面のサーバーは、配信の `app` の `schedule_changed` (`payload` は `{}`) をすべての接続へ送る
- 定期タスクの一覧と詳細の画面、一覧のボード、開いている会話の画面は、`app` の `schedule_changed` を受けたら、それぞれの API を読み直す。配信が途切れた端末も、開き直すと最新になる
- 新しい会話を作ったときは、既存の会話の知らせ (`conversation`) と一覧の更新で、一覧とツリーにも並ぶ。既存の会話に指示を届けたときも、既存の会話の知らせで一覧と会話の画面に反映する
- `GET /api/conversations/:id` の応答に `scheduleTasks` (その会話に結び付いた有効なタスクの `id`、`title`、`frequency`、`nextRunAt` を次の回の早い順にすべて) を足す。`nextRunAt` はタスクの `next_run_at` とする
- 画面は `GET /api/me` の応答の `timeZone` (Mac のタイムゾーン) を受け取り、定期タスクの時刻の表示と入力に使う。端末のタイムゾーンは使わない
- `GET /api/inbox` のカードと `GET /api/projects` の会話の行に、`scheduleTasks` (結び付いた有効なタスクを次の回の早い順に 2 件まで) と `scheduleTaskCount` (結び付いた有効なタスクの件数) を足す。閉じた会話では `scheduleTasks` を空配列にし、`scheduleTaskCount` を 0 にする

## API

定期タスクの API は `/api/schedule/tasks` の下に置く。応答の時刻は Unix ミリ秒の整数とする。画面のサーバーは読み取りを SQLite から行い、変更はランナーの口へ渡す。エラーの形と共通のコードは `DESIGN.md`「横断規約 > エラー応答」に従う。

### タスクの形

```json
{
  "id": "01J...",
  "title": "デプロイ確認",
  "prompt": "デプロイの状態を確認してください。",
  "timing": { "kind": "daily", "time": "09:00" },
  "target": {
    "kind": "conversation",
    "conversationId": "01J...",
    "projectId": "01J...",
    "projectName": "shop-api",
    "conversationTitle": "デプロイの確認",
    "conversationExists": true,
    "conversationClosed": false,
    "projectRemoved": false
  },
  "status": "active",
  "revision": 3,
  "nextRunAt": 1766880000000,
  "lastDeliveredAt": 1766793601000,
  "lastError": null,
  "historyPruned": false,
  "createdAt": 1766700000000,
  "updatedAt": 1766700000000,
  "lastDelivery": {
    "occurrenceAt": 1766793600000,
    "deliveredAt": 1766793601000,
    "conversationId": "01J...",
    "conversationTitle": "デプロイの確認",
    "conversationAvailable": true
  },
  "runNowAvailableAt": 1766793661000
}
```

- `target.conversationId` は、既存の会話の配達先ではその会話、`new_once` では作った会話 (まだ無ければ `null`)、`new` では `null` とする。`target.projectId` と `projectName` は、会話の配達先ではその会話のプロジェクト、新しい会話の配達先ではタスクに選んだプロジェクトとする
- `target.conversationExists`、`conversationClosed`、`projectRemoved` は、配達先の状態を画面に出すために返す。`conversationId` が `null` のときは `conversationTitle` を `null`、`conversationExists` と `conversationClosed` を偽にする
- `nextRunAt` は、タスクの `next_run_at` (Unix ミリ秒) で、有効なタスクで無ければ `null` とする。規則の次の回と前の配達から 60 秒後の遅い方が入っているので、画面はそのまま次に実行する時刻として出す
- `lastDelivery` は、まだ配達が無ければ `null` とする。`conversationAvailable` は、その会話が残っていて開けるかである
- `runNowAvailableAt` は、前の配達から 60 秒たつ時刻 (`lastDeliveredAt + 60 秒`) で、まだ配達が無ければ `null` とする

### GET /api/schedule/tasks

すべてのタスクを返す。

- 200: `{ "tasks": [<タスクの形>] }`。並びは、有効なタスクを次の回の早い順、続けて一時停止と終了のタスクを更新の新しい順とする
- 失敗: なし (読み取れないときは 500 `internal`)

### GET /api/schedule/tasks/:id

タスクを 1 件返す。

- 200: `{ "task": <タスクの形> }`
- 404 `not_found`: タスクが無い

### GET /api/schedule/tasks/:id/deliveries

配達の記録を新しい順に返す。

- クエリ: `limit` (1〜100、既定 20)、`before` (この `seq` より前の記録を返す。正の整数)
- 200: `{ "deliveries": [{ "seq", "occurrenceAt", "deliveredAt", "conversationId", "conversationTitle", "conversationAvailable", "prompt" }], "hasMore": <真偽>, "historyPruned": <真偽> }`
- 記録は `seq` の大きい順 (保存の新しい順) に並べる。`before` が無いときは最新から読む。`before` が正の整数でないときは 400 `invalid_input` を返す
- 404 `not_found`: タスクが無い

### POST /api/schedule/tasks

タスクを作る。

- 本文: `{ "title", "prompt", "timing", "target" }`。`target` は、`{ "kind": "conversation", "conversationId" }`、`{ "kind": "new_once", "projectId" }`、`{ "kind": "new", "projectId" }` のどれかとする
- 201: `{ "task": <タスクの形> }`
- 400 `invalid_input`: 題名・指示・時刻の規則の検査に落ちた、または次の回が求められない。`message` に理由を入れる
- 409 `conflict`: 配達先の会話が閉じているか見つからない、プロジェクトの登録が解除されている (`details.reason` は `target_unavailable`)、`expected_revision` が合わない (`details.reason` は `revision_mismatch`)
- 503 `runner_unavailable`: ランナーにつながらない

### PATCH /api/schedule/tasks/:id

タスクを変える。一時停止と再開もこの API で行う。

- 本文: `{ "expected_revision", "title"?, "prompt"?, "timing"?, "target"?, "active"? }`。変える項目は 1 つ以上とする
- 200: `{ "task": <タスクの形> }`
- 400 `invalid_input`: 入力の検査に落ちた、または次の回が求められない
- 404 `not_found`: タスクが無い
- 409 `conflict`: 版が合わない (`revision_mismatch`)、状態に合わない操作 (`state_mismatch`)、再開で次の回が求められない (`no_next_occurrence`)、変えた配達先が使えない (`target_unavailable`)。状態に合わない操作とは、有効なタスクの再開、一時停止中のタスクの一時停止、終了したタスクの一時停止と再開である。配達先を変えていないときは、配達先が今使えなくても保存できる。`message` に理由を入れ、`details.reason` を付ける
- 503 `runner_unavailable`

### POST /api/schedule/tasks/:id/run

タスクの指示を今すぐ 1 回配達する。状態は変えず、次の回は前の配達から 60 秒以内に来るときだけ 60 秒後にする。

- 本文: `{ "expected_revision" }`
- 200: `{ "conversationId", "conversationTitle", "deliveredAt" }`
- 404 `not_found`
- 409 `conflict`: 版が合わない (`revision_mismatch`)、前の配達から 60 秒たっていない (`delivery_interval`、`details.availableAt` に次に実行できる時刻)、配達先が使えない (`target_unavailable`)。`message` に理由を入れる
- 503 `runner_unavailable`

### DELETE /api/schedule/tasks/:id

タスクと配達の記録を消す。会話と、すでに届いた指示は残す。

- 本文: `{ "expected_revision" }`
- 200: `{ "id", "deleted": true }`
- 404 `not_found`
- 409 `conflict`: 版が合わない (`details.reason` は `revision_mismatch`)
- 503 `runner_unavailable`

### POST /api/schedule/tasks/clear-ended

終了したタスクと配達の記録をすべて消す。

- 本文: 無し (空のオブジェクト)
- 200: `{ "deleted": <消した件数> }`
- 503 `runner_unavailable`

### 会話と一覧の応答に足す値

- `GET /api/conversations/:id` の応答に `scheduleTasks: [{ "id", "title", "frequency", "nextRunAt" }]` を足す。その会話に結び付いた有効なタスクを次の回の早い順にすべて入れる。`nextRunAt` はタスクの `next_run_at` とする
- `GET /api/inbox` のカードと `GET /api/projects` の会話の行に、`scheduleTasks` (2 件まで) と `scheduleTaskCount` を足す。閉じた会話では `scheduleTasks` を空配列にし、`scheduleTaskCount` を 0 にする

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 時刻の規則の型、入力の検査、次の回の計算、頻度の文 (入出力を持たない関数) | 共有 | `src/shared/schedule/timing.ts` | 作る |
| タスクと配達の記録の型、タスクの状態の操作の結果 (入出力を持たない関数)、タスクの表し方 | 共有 | `src/shared/schedule/task.ts` | 作る |
| API の入出力のスキーマと、`scheduleTasks` の形 | 共有 | `src/shared/schedule/api.ts` | 作る |
| `scheduled_tasks`、`scheduled_task_deliveries`、`scheduled_task_involvements` の定義とマイグレーション | 共有 | `src/shared/db/schema.ts` | 足す |
| `origin` に `schedule` を足す。`user_message` の `payload` に `schedule` を足す。届く前の指示の `origin` と `delivery_context` に `schedule` を足す | 共有 | `src/shared/events.ts`、`src/shared/conversation/api.ts` | 足す |
| ターンの始まりの分類と、切り替え先へ渡す発言と履歴ツールで `schedule` を開発者の指示として扱う (`developerMessageOrigins` は変えない) | 共有 | `src/shared/activity/turn-origin.ts`、`src/shared/conversation/sqlite-agent-switch.ts` | 足す |
| 画面のサーバーからランナーへの口 (`/schedule/tasks` の各口と `/schedule/retry`) と、ランナーからの知らせ `schedule` | 共有 | `src/shared/ipc.ts` | 足す |
| 配信の `app` の `schedule_changed` | 共有 | `src/shared/ws.ts` | 足す |
| 会話の状態と一覧のカードの `scheduleTasks` | 共有 | `src/shared/conversation/api.ts`、`src/shared/inbox/schema.ts` | 足す |
| タスクの読み書き、配達の記録の追加と削除、関わった会話の読み書き、結び付いたタスクの読み出し → scheduled_tasks, scheduled_task_deliveries, scheduled_task_involvements | インフラ (Repository) | `src/runner/modules/schedule/adapter/schedule-repository.ts` | 作る |
| 管理の操作と配達の列 (FIFO)、タイマー、作成・変更・一時停止・再開・今すぐ実行・削除・終了したタスクの削除 | ユースケース | `src/runner/modules/schedule/usecase/schedule-service.ts` | 作る |
| 既存の会話への配達と、新しい会話の作成と最初の指示の配達 | ユースケース | `src/runner/modules/schedule/usecase/deliver.ts` | 作る |
| `schedule_create`・`schedule_list`・`schedule_view`・`schedule_edit` の登録と応答 | アダプター (MCP) | `src/runner/modules/schedule/adapter/schedule-tools.ts` | 作る |
| ランナーの口 (`/schedule/tasks` の作成・変更・実行・削除・終了したタスクの削除) | アダプター | `src/runner/modules/schedule/adapter/ipc-routes.ts` | 作る |
| タスクの状態の操作の結果の純粋な関数と、そのテスト | ドメイン | `src/runner/modules/schedule/domain/task.ts` | 作る |
| 時刻の規則の計算の純粋な関数と、そのテスト (property テストを含む) | ドメイン | `src/runner/modules/schedule/domain/timing.ts`、`src/runner/modules/schedule/domain/timing.prop.test.ts` | 作る |
| 配達の順、新しい会話の作成と最初の指示の配達、起動時の過ぎた回の配達、タイマーの組み立てと停止 | 組み立て | `src/runner/app.ts` | 足す |
| 既存の会話への `schedule` の指示の受け付け、預ける、まとめずに別の `user_message` として届ける、工程を戻す (`inputRecorded` は出さない) | ユースケース | `src/runner/modules/conversation/usecase/send.ts`、`src/runner/modules/conversation/usecase/deliver-queue.ts`、`src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 届く前の指示に `schedule` の origin と `delivery_context` を持たせ、`schedule` を開発者の届く前の指示の一覧・編集・取り消し・まとめの対象から外す → queued_instructions | インフラ、ユースケース | `src/shared/db/schema.ts`、`src/shared/conversation/sqlite-public-conversation.ts`、`src/runner/modules/conversation/domain/conversation-store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts`、`src/runner/modules/conversation/adapter/conversation-creation-store.ts`、`src/runner/modules/conversation/adapter/implementation-store.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/server/modules/conversation/adapter/repository.ts`、`src/server/modules/conversation/adapter/message-repository.ts` | 足す |
| Codex の `mantra_timeline` に 4 つのツールを足す | アダプター | `src/runner/modules/conversation/adapter/timeline-mcp.ts` | 足す |
| 教訓を拾うときの `schedule` の分類 (mantra が送った発言) | ドメイン | `src/runner/modules/flow/domain/lessons.ts` | 足す |
| タスクの読み出しとランナーへの操作の転送の API | アダプター | `src/server/modules/schedule/adapter/http.ts`、`src/server/modules/schedule/adapter/repository.ts` | 作る |
| 会話の詳細と一覧のカードに `scheduleTasks` を足す | アダプター | `src/server/modules/conversation/adapter/repository.ts`、`src/server/modules/inbox/adapter/inbox-repository.ts` | 足す |
| `schedule` の知らせを受けて `schedule_changed` を配る | アダプター | `src/server/ws-hub.ts` | 足す |
| Mac のタイムゾーンを画面に返す (`GET /api/me` の `timeZone`) | アダプター | `src/server/modules/settings/adapter/server-state.ts`、`src/shared/api.ts` | 足す |
| 会話を開き直したときにランナーの `/schedule/retry` を呼ぶ | ユースケース | `src/server/modules/conversation/usecase/reopen.ts`、`src/server/modules/stock/adapter/settle-send.ts` | 足す |
| API と配信の組み立て | 組み立て | `src/server/app.ts`、`src/server/main.ts` | 足す |
| `/schedule` の画面の URL、`opensMainView`、画面の記憶 | UI | `src/front/lib/routes.ts` | 足す |
| 左のツリーの「定期タスク」 | UI | `src/front/components/tree.tsx` | 足す |
| 時計のアイコン `clock` | UI | `src/front/components/NfIcon.tsx` | 足す |
| 定期タスクの API の呼び出しと状態 | UI | `src/front/lib/schedule/api.ts`、`src/front/lib/schedule/store.ts` | 作る |
| PC の一覧・詳細・記録・新規の画面と編集の欄の状態 | UI | `src/front/pages/schedule/schedule-page.tsx`、`src/front/pages/schedule/schedule-detail-page.tsx`、`src/front/pages/schedule/schedule-editor.tsx`、`src/front/pages/schedule/schedule-records.tsx`、`src/front/pages/schedule/editor-state.ts` | 作る |
| スマホの一覧・詳細・記録・新規の画面。詳細の削除が成功したとき・詳細を開いているあいだに削除されたとき・見つからないとき・読み込みに失敗したときは、積んだ画面を戻って一覧のタブの画面に着く | UI | `src/front/phone/screens/ScheduleScreens.tsx` | 作る |
| スマホの定期タスクの URL の解釈と画面の切り替え | UI | `src/front/phone/routes.ts`、`src/front/phone/PhoneApp.tsx` | 足す |
| 会話の見出しの時計とポップオーバー | UI | `src/front/components/conversation/ScheduleClock.tsx` | 作る |
| 会話の状態の `scheduleTasks` と、会話の画面への時計の追加 | UI | `src/front/pages/conversation/ConversationPage.tsx`、`src/front/lib/conversation/workspace.tsx`、`src/front/lib/conversation/conversation-store.ts` | 足す |
| スマホの会話の上の帯の時計とシート | UI | `src/front/phone/screens/ConversationScreen.tsx` | 足す |
| 一覧のカードの時計の印と吹き出し | UI | `src/front/components/board/inbox-board.tsx` | 足す |
| 一覧のボードの `schedule_changed` での読み直し | UI | `src/front/lib/inbox-store.ts` | 足す |
| スマホの一覧の行の時計の印 | UI | `src/front/phone/screens/ListScreens.tsx` | 足す |
| `schedule` の発言の「定期タスク」の札と本文 | UI | `src/front/lib/conversation/lines.ts` | 足す |
| 画面の組み立てと `schedule_changed` での読み直し | UI | `src/front/desktop.tsx`、`src/front/App.tsx` | 足す |
| 画面の見本 (PC とスマホ) | 文書 | `docs/design/UI_SKETCH.html` | 足す |
| 結合と単体のテスト、property テスト、画面のテスト (スマホの詳細から一覧へ戻るテストを含む) | テスト | `src/runner/modules/schedule/schedule-integration.test.ts`、`src/runner/modules/schedule/domain/task.test.ts`、`src/runner/modules/schedule/domain/timing.test.ts`、`src/runner/modules/schedule/domain/timing.prop.test.ts`、`src/runner/modules/schedule/adapter/schedule-tools.test.ts`、`src/server/modules/schedule/adapter/schedule-routes.test.ts`、`src/front/pages/schedule/schedule-page.test.tsx`、`src/front/phone/screens/ScheduleScreens.test.tsx`、`src/front/components/conversation/ScheduleClock.test.tsx` | 作る |

マイグレーションは `DESIGN.md`「開発・検証コマンド」のマイグレーションの生成で `src/shared/db/migrations` の下に足す。

## エッジケースの決定

1. 空・最小データ: タスクが 0 件なら一覧に「定期タスクはありません」を出す。題名と指示が 1 文字でも作れる。配達の記録が 0 件なら「配達の記録はまだありません」を出す。会話に結び付いた有効なタスクが無ければ、時計も印も出さない。配達の記録が 1 件だけのタスクの記録のタブは、その 1 件を出す
2. 上限・境界値: 題名は 120 文字、指示は 8,000 文字までをコードポイントで数え、超えたら切り捨てずに理由を返す。cron の式は 5 項目で、探索は 400 年を上限にする。毎月の日は 1〜31 で、月に無い日は月末に配達する。間隔は分が 1〜10080、時間が 1〜8760 とする。記録はタスクごとに最新 200 件・30 日分を残し、最新の 1 件は必ず残す。一覧の記録のページは 20 件で、上限は 100 件とする。タスクの件数に上限は設けない
3. エラー時に利用者へ見えるもの: API は `DESIGN.md`「横断規約 > エラー応答」の形で返し、画面は `message` を出す。配達できない理由は詳細と一覧の行に出す。保存の失敗は欄の値を保って理由を出す。つながらないときは「保存できませんでした。もう一度お試しください。」を出す。配達の記録の読み込みに失敗したら、前に読めた記録を残して理由と「再読み込み」を出す
4. 並行操作・二重実行: すべての管理の操作と配達は、ランナーの 1 つの列で直列にする。更新・削除・一時停止・再開・今すぐ実行は `expected_revision` を照合し、合わなければ 409 で何も書かない。今すぐ実行を続けて 2 回送っても、2 回目は 60 秒の間隔で 409 になる。終了したタスクを消す操作を 2 回送っても、2 回目は 0 件で何もしない。削除の 2 回目は 404 になる。新しい会話の作成と配達は 1 つの取引で行い、途中で落ちても会話や記録が半端に残らない
5. 再表示時の整合: 一覧・詳細・記録は API から読み直し、配信の `schedule_changed` を受けたら読み直す。配信が途切れた端末も、開き直すと最新になる。記録は保存の順 (新しい順) に並べ、時計が戻っても順を変えない。詳細の欄は、表示のあいだは外からの更新に追従し、書き換えの途中は値を保って競合として知らせる
6. 表示の寿命: 削除の確認は「いいえ (n)」を押すか、別の画面へ移ると消える。お知らせ (削除した、終了したタスクを消した) は既存のお知らせの寿命に従う。詳細の競合の文は「最新を読み込む」を押すまで残る。会話の時計と一覧の印は、結び付いた有効なタスクが無くなったら消える。配達できませんの理由は、次に配達できたときか、タスクを読み直したときに消える
7. 送る前のデータ: 詳細の欄の書きかけは画面を移ると捨てる。保存するまでタスクに反映せず、端末の画面ごとに持つ。削除の確認中にほかの端末でタスクが変わっても、確認を出した時点のタスクを対象にし、版が合わなければ失敗する
8. 状態の移り変わり: タスクの状態は `active` / `paused` / `ended` で、「タスクの状態と操作の結果」の表で決まる。編集の欄の状態は「タスクの編集の欄」の状態機械の表で決まる
9. 自動で進むこと: 時刻の配達は、ランナーが動いているあいだ自動で行う。起動時に過ぎた回を 1 回だけ配達する。失敗した配達は自動で繰り返さず、管理の操作・会話を開き直したとき・起動・別のタスクの時刻の配達のときに試す。AI のツールで作ったタスクも同じに動く。終了したタスクは自動で消さず、開発者が消す
10. 端末と画面をまたぐこと: タスクと配達の記録はサーバーに 1 つだけ持ち、PC とスマホで同じに見える。一覧は PC では左のツリーの「定期タスク」、スマホでは下のタブの「定期タスク」から開く。欄の書きかけは端末の画面ごとに持つ。時計・印・一覧・詳細は配信でどの端末も更新される。画面を開いていない間も配達は続く
11. 並びと数え方: 一覧は有効を次の回の早い順、一時停止と終了を更新の新しい順に並べる。結び付いたタスクは次の回の早い順に並べる。記録は新しい順 (保存の順) に並べる。経過と「あと <時間>」は端末の時計で計算し、時刻は Mac のタイムゾーンで出す。タスクの件数は状態を問わずすべて数え、時計と印は有効なタスクだけを数える
12. 既存への波及:
    - `origin` に `schedule` を足す。会話の表示 (PC とスマホ) では「定期タスク」の札で出す。教訓を拾うときは `mantra` が送った発言として扱い、開発者の発言に数えない。切り替え先へ渡す発言と履歴ツール、ターンの始まりの分類では開発者の指示として扱う。`developerMessageOrigins` は変えない。`schedule` の `user_message` を記録したときは `inputRecorded` を出さず、題名の仮の題名と要約の対象にしない。工程の戻しは `schedule` の `user_message` を記録したときに行う
    - 届く前の指示の `origin` に `schedule` を足し、`delivery_context` に `schedule` (`task_id`、`title`、`occurrence_at` (Unix ミリ秒)) を持たせる。`schedule` の届く前の指示は開発者の「届く前の指示」の一覧・編集・取り消し・まとめの対象から外し、別の `user_message` として届ける。`queued_instructions` を origin で絞る既存の SQL すべてに `schedule` を足す (`src/shared/conversation/sqlite-public-conversation.ts`、`src/server/modules/conversation/adapter/repository.ts`、`message-repository.ts`、`src/runner/modules/conversation/adapter/conversation-creation-store.ts`、`implementation-store.ts`、`sqlite-conversation-store.ts` の `queue` と `dequeue`、`runtime.ts` の `SeparateQueuedOrigin`)
    - 新しい会話の作成と最初の指示の配達は、本書「新しい会話の作成と最初の指示の配達」に従う。元の会話が無いので、`conversation_creations` の記録と元の会話の確認は行わない。`features/conversation.md`「会話の題名」の「最初の指示から付ける題名」に、`schedule` の最初の指示では仮の題名と要約を付けないことを足す
    - `features/conversation-stage.md`「完了かペンディングかマージ承認の会話への開発者の入力」に、定期タスクの指示が届いたときの工程の戻しを足す (開発者の入力の一覧には入れず、PR の自動マージの記録があり開いている PR があるときは戻さず自動マージの記録も変えない)
    - `features/conversation.md`「会話の種類ごとに渡すツール」の `chat` の一覧と、`features/agent.md`「Codex で計画のツールを渡す」の `mantra_timeline` の一覧に 4 つのツールを足す。`src/server/modules/conversation/adapter/http.test.ts`、`src/runner/modules/conversation/adapter/timeline-mcp.test.ts`、`src/runner/modules/conversation/adapter/codex-app-server.test.ts` のツールの一覧を合わせる
    - `features/runtime.md`「書くプロセスの分担」に `scheduled_tasks`・`scheduled_task_deliveries`・`scheduled_task_involvements` を足す。「画面のサーバーからランナーへの操作」に schedule の口と `/schedule/retry` を足し、「ランナーからの知らせ」に `schedule` を足す。「配信 (`/ws`)」の `app` の一覧に `schedule_changed` を足す。「会話の記録の種類」の `UserMessage` の型に `schedule` を足す
    - `features/inbox.md` のカードと `features/phone.md` の一覧の行に時計の印を足す。`GET /api/inbox` と `GET /api/projects` の応答に `scheduleTasks` と `scheduleTaskCount` を足す。`features/buffer-ui.md`「画面のアイコン」に `clock` を足し、左のツリーの下部に「定期タスク」を足す。`features/buffer-ui.md`「画面の URL」に `/schedule` の画面を足す
    - `features/phone.md`「画面と URL」に `/schedule` の画面を足し、親の画面の説明に `/schedule` を足す。「画面ごとの操作」に定期タスクの画面とシートの行を足し、「一覧の更新とほかの端末」に `schedule_changed` での読み直しを足す。`features/operations.md`「設定の画面」は変えない (定期タスクの設定は無い)
    - スマホの下のタブに「定期タスク」を足すので、`features/phone.md`「画面と URL」のタブの一覧を 5 つにし、`/schedule` を定期タスクの一覧のタブにする。「画面ごとの操作」に定期タスクのタブとタブの画面の行を足し、「何を作るか」の流れと「特性と検証」と「エッジケースの決定」を合わせる。`docs/design/OVERVIEW.md`「仕事の流れ」の定期タスクの文を合わせる。`docs/design/USECASES.md` の BR-080 のタブの一覧に定期タスクを足す。`docs/design/UI_SKETCH.html` のスマホの下のタブに「定期タスク」を足して 5 つにし、`phone-schedule` などの一覧の見本を下のタブと状況の行を出すタブの画面に直す。`src/front/phone/routes.ts` の `PhoneTab` と `tabUrls` に `schedule` を足し、`src/front/phone/parts.tsx` の `TabBar` のタブを 5 つにし、`src/front/phone/PhoneApp.tsx` の `schedule` の画面を `TabScreen` で包む。`src/front/phone/screens/ScheduleScreens.tsx` の詳細の削除・見つからない・読み込み失敗の遷移を `navigation.returnToTab("schedule")` に変える。`src/front/phone/PhoneApp.test.tsx` と `src/front/phone/routes.test.ts` の下のタブの数 (4 つ) を確かめるテストを 5 つに合わせ、`e2e/phone.spec.ts` の下のタブのテストに定期タスクを足す
    - `docs/design/DESIGN.md`「目的とスコープ」「アーキテクチャと技術選定」(コンテキストに `schedule` を足す)「データスキーマ」「トランザクション境界」「API 一覧」「横断規約 > 挙動の方針」を合わせる。`docs/design/OVERVIEW.md`「機能の一覧」を合わせる。`docs/design/USECASES.md` に UC-019 と BR を足し、挙動の方針 P2 に定期タスクの例外を足し、`docs/design/USER_STORIES.md` に US-103 を足す
    - 画面の見本 (`docs/design/UI_SKETCH.html`) に schedule の画面を足す
    - 次の既存のテストを、`schedule` の origin、届く前の指示の扱い、ツールの一覧、スマホの URL、一覧の配信の変更に合わせる: `src/front/lib/conversation/lines.test.ts`、`src/shared/activity/turn-origin.test.ts`、`src/runner/modules/flow/domain/lessons.prop.test.ts`、`src/runner/modules/conversation/adapter/conversation.test.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.test.ts`、`src/front/phone/routes.test.ts`、`src/front/phone/PhoneApp.test.tsx`、`src/front/lib/inbox-store.test.tsx`、`src/front/pages/conversation/ConversationPage.test.tsx`、`src/front/components/board/inbox-board.test.tsx`

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-103）左のツリーの「定期タスク」を選ぶと定期タスクの一覧が開き、有効なタスクが次の回の早い順に、一時停止と終了のタスクが更新の新しい順に、状態・頻度・次に実行する時刻とともに並ぶ | 単体 |
| （US-103）管理画面で題名・指示・配達先・実行時刻を入れて作成すると、タスクが作られて一覧に並び、詳細に次に実行する時刻が出る | E2E |
| （US-103）時刻になると、選んだ会話に「定期タスク」の札の指示が届き、会話の AI がその指示を読んで作業を始める | E2E |
| （US-103）会話で AI に頼むと、AI が `schedule_create` で定期タスクを作り、会話の見出しの時計からそのタスクの詳細を開ける | E2E |
| （US-103）既存の会話に届けるタスクでは、その会話が作業中なら、指示は届く前の指示に預けられ、番が終わってから開発者の指示と分けて別の「定期タスク」の札の発言として届く | 結合 |
| （US-103）最初の実行で会話を作って使い回すタスクでは、最初の配達でプロジェクトのディレクトリに題名がタスクの題名の会話が作られて指示が届き、次の配達は同じ会話に届く | 結合 |
| （US-103）実行のたびに新しい会話を作るタスクでは、配達のたびにプロジェクトのディレクトリに「<題名> · <日時>」の新しい会話が作られ、それぞれに指示が届く | 結合 |
| （US-103）閉じた会話・削除された会話・登録を解除したプロジェクトに届けるタスクは、時刻になっても配達されず、詳細に理由が出て、タイマーがすぐに何度も起きない。会話を開き直すか、タスクを編集して保存するか、一時停止のタスクを再開するか、配達先が使えるようになったあとに今すぐ実行するか、ランナーを起動し直すと配達される | 結合 |
| （US-103）同じタスクの配達は前の配達から 60 秒空き、60 秒以内の今すぐ実行は理由と次に実行できる時刻を返して断られ、時刻の配達は 60 秒たってから 1 回だけ届く | 結合 |
| （US-103）配達の記録は新しい順に 20 件ずつ読め、回の時刻・届けた会話・保存した指示が出て、さらに読み込むで続きが読める | 結合 |
| （US-103）配達の記録はタスクごとに最新 200 件・30 日分だけ残し、超えた古い記録は消え、最新の 1 件は必ず残り、最後のページに古い記録を消したことが出る | 結合 |
| （US-103）一時停止すると次の回の配達が止まり、再開すると次の回が計算されて配達が再開する。終了したタスクと一時停止したタスクは、時刻が来ても配達されない | 結合 |
| （US-103）1 回のタスクは時刻の配達をすると終了し、繰り返しのタスクは規則の最後の回を配達すると終了する。今すぐ実行では終了せず、終了したタスクも今すぐ実行で 1 回配達でき、時刻を変えると有効に戻る | 結合 |
| （US-103）タスクを編集すると、変えた項目だけが保存され、配達済みの記録の指示は変わらず、次の回は新しい規則から計算される。ほかでタスクが変わっていたときは版の不一致で保存されず、読み直しを案内される | 結合 |
| （US-103）タスクを削除すると、タスクと配達の記録が消え、会話とすでに届いた指示は残る。終了したタスクを消す操作は終了したタスクだけを消し、有効と一時停止のタスクは残す | 結合 |
| （US-103）AI のツールで、作成・一覧・表示・更新・一時停止・再開・削除ができ、スレッドからは断られ、サブエージェントからは使えない | 結合 |
| （US-103）AI のツールに、過去の時刻の 1 回・存在しない時刻・範囲外の数や曜日・受け付けない cron の式を渡すと、作らずに理由と直し方を返す | 単体 |
| （US-103）PC の会話の見出しの時計は、その会話に結び付いた有効なタスクがあるときだけ出て、1 件ならそのタスクの詳細を開き、2 件以上なら一覧のポップオーバーを開いて選んだタスクの詳細を開ける | 単体 |
| （US-103）一覧のカードには、結び付いた有効なタスクがある閉じていない会話にだけ時計の印が出て、マウスを乗せるかフォーカスすると最大 2 件のタスクの題名・頻度・次に実行する時刻が出る。スマホの一覧の行にも同じ印が出る | 単体 |
| （US-103）スマホでも定期タスクの一覧・詳細・記録を開き、一覧は既定で有効なタスクだけを出し、作成・編集・一時停止・再開・今すぐ実行・削除ができ、削除は確認を挟まずに実行される | 単体 |
| （US-103）スマホの下のタブに一覧・プロジェクト・検索・改善案と並んで定期タスクがあり、押すと定期タスクの一覧が開く | E2E |
| （US-103）スマホの定期タスクの一覧は下のタブと状況の行を出し、定期タスクのタブが現在のページとして選ばれ、上の帯に戻るが出ない | 単体 |
| （US-103）スマホの定期タスクの詳細の削除が成功したときと、詳細を開いているあいだに削除されたときと、見つからない・読み込みに失敗したときに一覧へ戻ると、積んだ画面を戻って定期タスクの一覧のタブの画面に着き、ブラウザの戻るで詳細にも重複した一覧にも戻らない | 単体 |
| （US-103）スマホの画面の幅が 320px でも、下のタブの 5 つのラベルが折り返さず、はみ出さない | E2E |
| （US-103）ランナーを起動し直すと、過ぎた回は 1 回だけ (最新の回) 配達され、次の回は規則から求め直され、30 日後の回でもタイマーはすぐに起きない | 結合 |
| （US-103）配達できない理由は詳細に出て、配達先を変えずにタスクを編集して保存でき、配達できたときに理由が消える。詳細の書きかけの欄は、ほかでタスクが変わると競合として保存を止め、最新を読み込むまで保存できない | 単体 |

- 結合は本物の SQLite と、偽物の時計、Agent SDK の偽物で確かめる。ランナーを起動し直すテストと、会話を閉じる・削除する・プロジェクトの登録を解除するテストは、偽物の時計と本物のランナーの起動の口で作る
- E2E は、偽物の AI が `schedule_create` を呼ぶ台本と、時計を進める口で、管理画面で作ったタスクの指示が会話に届く流れと、会話で作ったタスクの詳細を時計から開く流れを通す

E2E 対象動線: （US-103）管理画面で題名・指示・配達先・実行時刻を入れて作成すると、タスクが作られて一覧に並び、詳細に次に実行する時刻が出る

E2E 対象動線: （US-103）時刻になると、選んだ会話に「定期タスク」の札の指示が届き、会話の AI がその指示を読んで作業を始める

E2E 対象動線: （US-103）会話で AI に頼むと、AI が `schedule_create` で定期タスクを作り、会話の見出しの時計からそのタスクの詳細を開ける

E2E 対象動線: （US-103）スマホの下のタブに一覧・プロジェクト・検索・改善案と並んで定期タスクがあり、押すと定期タスクの一覧が開く

E2E 対象動線: （US-103）スマホの画面の幅が 320px でも、下のタブの 5 つのラベルが折り返さず、はみ出さない
