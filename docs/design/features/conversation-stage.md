# 会話の工程と PR

- 種別: 機能設計書
- 対象 UC: UC-011 (docs/design/USECASES.md)

## 何を作るか

会話ごとに、いまどの工程にいるかと、PR がどの段階にあるかを決める機能である。完了と PR より前の工程とマージ承認は会話の AI が知らせ、PR と merge 済みはアプリが GitHub の PR から決める。
開発者はコマンドで会話のステータスを変えられる。ペンディングにすると、中断した会話をペンディングのカラムに置ける。完了かペンディングの会話に開発者が入力すると、アプリが応答に戻す。AI は依頼全体のゴールを達成したと確かめたときだけ完了を知らせる。

**使う人**: 開発者。一覧のカードと会話の画面で、工程と PR の段階を読む。

**流れ**:

1. 開発者が設計や実装を頼む。設計を完了すると、実装は別の会話で進む。設計だけの依頼なら実装は始まらない
2. AI は、工程が変わるたびにツールで知らせる。依頼全体のゴールを達成したと確かめたら、完了を知らせる。作業場所に未コミットの変更か未 push のコミットが残っていれば記録しない。PR を出して CI がパスしたらマージする流れでは、PR が結びついていなければ記録しない
3. AI は PR を作ると、その URL を知らせる。アプリは PR の状態を GitHub で確かめる
4. open の PR がある会話は PR の工程になる。すべての PR が merge され、完了や設計完了の知らせが無く、merge より後に別の工程も知らせていなければ merge 済みになる
5. 開発者がコマンドでステータスを変えると、そのカラムへ移る。ペンディングは、中断した会話を置くステータスである
6. 一覧のカードが工程のカラムへ移り、PR と merge 済みのカードは PR の段階を出す
7. 完了かペンディングの会話に開発者が入力を送ると、アプリは工程を応答に戻す。AI はその作業の工程を知らせ直す
8. AI がマージ承認を知らせるとカードはマージ承認のカラムへ移り、開発者がマージを承認するとアプリが手元の既定ブランチに merge して完了にする

**工程**:

| 工程 | 決めるもの | 意味 |
| --- | --- | --- |
| 応答 | AI (知らせが無いときも)、開発者 | 質問への回答や調査をしている |
| 設計 / 設計レビュー | AI、開発者 | 設計書を書いているか、設計をレビューしている |
| 実装 / 実装レビュー | AI、開発者 | コードやテストを変えているか、変更をレビューしている |
| マージ承認 | AI、開発者、アプリ | 証跡を確かめて merge を承認する |
| 完了 | AI、開発者、アプリ | 依頼全体のゴールを達成したか、マージが済んだ |
| ペンディング | 開発者 | 中断した会話を置いている |
| PR | アプリ | open の PR がある |
| 設計完了 | アプリ | 承認した設計の完了を受け付けた |
| merge 済み | アプリ | 会話の PR がすべて merge された (まだ完了ではない) |

**主な決まり**:

- 工程は決まった順に進まなくてよい。AI が知らせた工程か、開発者が指定したステータスへそのまま移り、前の工程へも戻る
- open の PR がある会話は、開発者がステータスを指定したときを除き、PR の工程にする
- 完了にするのは、AI か開発者が完了にしたときと、開発者がマージを承認したときである
- 完了の知らせは、未コミットの変更か未 push のコミットが残っているあいだ、または PR を出して CI がパスしたらマージする流れで PR が結びついていないあいだは受け付けない。マージ承認の知らせは、未コミットの変更が残っているあいだは受け付けない
- 完了かペンディングの会話に開発者の入力が届くと、工程を応答に戻す。マージ承認の会話に開発者の入力が届くと、工程を実装に戻す
- アプリは工程で AI を始めたり止めたりしない。マージの操作 (列の処理)、コンフリクトのとき、PR を出して CI がパスしたらマージする操作のときだけ AI を動かす
- 工程が変わるたびに時刻を付けて記録する

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| AI が知らせる工程の記録 (`report_conversation_stage`、`complete_design`、開き直し、完了かペンディングかマージ承認の会話への開発者の入力、マージの操作) | 契約 | 状態機械: どの工程からどの工程へも知らせだけで移り、移れない組が無い。完了とマージ承認の知らせを受け付けない条件は、知らせを記録する前の検査で、工程を増やさない。開き直しと完了かペンディングの会話への開発者の入力は工程を応答に戻し、マージ承認の会話への開発者の入力とコンフリクトは実装に戻すだけで、移る先は 1 つである |
| 開発者がステータスを変える操作 (`:status` と `PUT /api/conversations/:id/status`) | 契約 | 状態機械: どの工程からでも指定した値へ移り、移れない組が無い。閉じた会話とスレッドは受け付けない。書き込みは工程の移り変わりの記録と同じトランザクションに従う |
| ステータスの候補 | なし | 状態機械: 候補は固定の表から決まり、状態を持たない。デシジョンテーブル: 絞る語で残す候補と並びが決まり、絞り込みは単純な filter で決まるので、組み合わせの表を作るほど分かれない。候補のウィンドウの出し方は `features/buffer-ui.md`「コマンド行の補完」が持つ |
| AI が知らせる PR の記録 (`report_pull_request`) | 契約 | 状態機械: 結びつけを足すだけで、外す操作が無い |
| PR の確認 (取得の契機、gh の呼び出し、保存) | シーケンス | 状態機械: PR の状態は GitHub が持ち、アプリは取得した値を写すだけである。取得は契機によらず同じ手順をたどる |
| PR の段階と、会話の工程の決め方 | デシジョンテーブル | 状態機械: 保存した工程、手動で設定した印、PR の集合から毎回決まり、自分では状態を持たない |
| 工程の移り変わりの記録 | 不変条件 | シーケンス: 書く順は会話の工程を書くトランザクションに従うだけで、守るのは「求めた工程が変わったときだけ 1 行足す」ことである |

## 入出力と振る舞い

### この機能の前提

- 本書は、会話の工程と PR の段階の正本である。一覧のカラムとカードの文 (`features/inbox.md`)、作業中の表示の工程 (`features/work-monitor.md`「作業の状況の求め方」) は、本書で求めた値を使う
- 対象は開発者が始めた会話 (`kind` が `chat`) である。スレッドは元の会話の行に畳むので、工程を持たない。スレッドには本書のツールを渡さない
- 一覧の行のセクション (判断待ち・指示待ち・作業中) と、PR の段階と手動のステータスで要対応に出すかの決め方は `features/inbox.md`「一覧のセクション分け」が持つ
- GitHub の読み取りは、プロジェクトのディレクトリで `gh` を実行して行う。`gh` が無いときと認証が切れたときは、下の「PR を読む」の読めないときと同じに扱う
- 表とその列の定義は DESIGN.md「データスキーマ」が正本である

### 開発者がステータスを変える

開発者は、PC のコマンド行で `:status <値>` を実行すると、会話のステータスを変えられる。一覧とプロジェクトのボードでは、同じカラムの複数のカードを `m` でマークし、移動先のカラムを選んで Enter でまとめて手動のステータスに変えられる (`features/inbox.md`「カードをまとめて移す」)。値は移動先のカラムから決まり、応答は `reply`、設計は `design`、実装は `implement`、ペンディングは `pending`、完了は `done` になる。会話のステータスは、本書でいう会話の工程の値である。指定できる値と、その値が置かれるカラムは次のとおりとする。表の順に候補に並べる。

| 値 | 画面の工程 | カラム | 意味 |
| --- | --- | --- | --- |
| `reply` | 応答 | 応答 | 質問への回答や調査に戻る |
| `design` | 設計 | 設計 | 設計書を書く |
| `design_review` | 設計レビュー | 設計 | 設計をレビューする |
| `implement` | 実装 | 実装 | コードやテストを変える |
| `impl_review` | 実装レビュー | 実装 | 変更をレビューする |
| `pending` | ペンディング | ペンディング | 中断した会話を置く |
| `done` | 完了 | 完了 | 依頼された作業を終える |

- `design_completed`・`merge_approval`・`pr`・`merged` は指定できない。設計完了は `complete_design` が確定し、マージ承認は AI の知らせとマージの操作で移り、PR と merge 済みはアプリが PR から決める値である
- `pending` は開発者だけが設定できる。AI が知らせる工程の値には含めない (`reportedConversationStages`)
- 手動で設定したステータスは、保存した工程 (`conversations.stage`) に書く。あわせて `stage_changed_at` をその時刻にし、手動で設定した印 (`stage_manual`) を付ける
- 手動で設定したステータスは、PR の状態より優先する。open の PR がある会話でも、指定したステータスのカラムに置く。PR の段階の行はカードに残す (`features/inbox.md`「カードの中身」)
- 会話のステータスが変わっても、アプリは AI を始めることも止めることもしない。工程の移り変わりの記録は、求めた工程が変わったときだけ、きっかけ `manual` で足す
- 手動で設定した印は、次のどれかで外れる
  - AI が `report_conversation_stage` で工程を知らせたとき (同じ値のときも外す)
  - 設計の完了 (`complete_design`) を確定したとき
  - 完了かペンディングの会話に開発者の入力が届き、工程を応答に戻したとき
  - マージ承認の会話に開発者の入力が届き、工程を実装に戻したとき
  - マージの操作で工程を完了にしたとき
  - 会話を開き直して保存した工程を空にしたとき
- 手動で設定したステータスの会話でも、AI が質問を渡すか失敗などで判断を待つあいだは、要対応のカラムに出す。AI が質問なしで番を終えるか、開発者が AI を止めたときは、手動で設定したステータスのカラムに置く (`features/inbox.md`「ボードのカラム」)
- 完了かペンディングの会話に開発者の入力が届くと、ランナーは工程を応答に戻し、手動で設定した印を外す (下の「完了かペンディングかマージ承認の会話への開発者の入力」)
- 手動で設定したステータスは、完了かペンディングかマージ承認のとき以外、開発者の入力だけでは戻さない。AI が次に工程を知らせたときに、その工程になる
- 閉じた会話とスレッドは、ステータスを変えられない。閉じた会話は開き直してから変える。エラーの文は API の節に従う
- 同じ値が既に手動で設定されているときは、何も書かない。それ以外は、同じ値が AI の知らせで入っているときも、手動で設定した印を付けて時刻を書き直す
- ステータスを変えた結果は、ボードとツリーでカードや行が移るときは見て分かるので、メッセージを出さない。カードが要対応に残るときや、ツリーの行が移らないとき、会話の画面など移りが見えない画面から実行したときは、メッセージ行に「ステータスを<画面の工程名>にしました」と出す

決定: 手動で設定したステータスを PR より優先する
理由: 中断した会話をペンディングに置くなど、開発者が作業の流れと関係なく会話を整理したい場面がある。open の PR があるあいだ PR のカラムに残ると、ペンディングに置けない
採らなかった案: open の PR があるあいだは PR のカラムのままにする (PR が merge か close されるまで、開発者が会話をペンディングに置けない)

決定: 手動で設定したステータスも、AI が工程を知らせたときは AI の知らせた工程にする
理由: AI は会話の中で作業を進めており、いま何をしているかを知っている。開発者の指定を残すと、作業が進んでもカードが古いステータスのカラムに残る
採らなかった案: 手動で設定したステータスを固定し、解除のコマンドを別に作る (解除を忘れると、AI が作業を進めてもカードが動かない)

#### コマンドの対象の会話

`:status` は、操作中の場所から会話を 1 つ決めて変える。次の表の順に当てはめる。

| 操作中の場所 | 対象の会話 | 会話が決まらないとき |
| --- | --- | --- |
| 分割ウィンドウに会話の画面 (会話のファイルや変更の一覧を含む) | その会話 | — |
| 一覧かプロジェクトのボード | カーソルのカードの会話 | カーソルが「ほか <件数> 件を表示する」か「会話を始める」のカードのとき |
| 左のツリー | フォーカスのある会話の行の会話 | フォーカスがプロジェクト・見出し・ターミナル・検索欄・ボタンのとき |
| 右のウィンドウで、会話のタイムライン・タスクの詳細・サブエージェント・実行中のコマンド・ストックの一覧・ストックの 1 件の表示・スレッドの一覧・会話の範囲のファイルツリーを出している | その会話 (`stock-item` は `parent` の会話) | — |
| 右のウィンドウでスレッドの表示を出している | 無し (スレッドは変えられないというエラー) | — |
| 右のウィンドウで、操作中の会話が無い画面の案内を出している | 無し | 会話が特定できないというエラー |
| 右のウィンドウで、プロジェクトの worktree・ファイルツリー・バックアップ・メッセージの一覧を出している | 無し | 会話が特定できないというエラー |
| 入力欄にフォーカスがある | 入力欄の送り先の会話 | 送り先がスレッドのときは、スレッドは変えられないというエラー |
| そのほかの画面 (設定、ヘルプ、統計、改善案、検索、ターミナルなど) | 無し | 会話が特定できないというエラー |

- 会話が決まらないときは、メッセージ行に「ステータスを変える会話がありません。会話を開くか、一覧でカードを選んでから実行してください」と出す
- スレッドのときは、メッセージ行に「スレッドのステータスは変えられません」と出す
- 引数がないか 2 つ以上あるときは、メッセージ行に「使い方: :status <ステータス>」と出す
- 指定した値が表に無いときは、メッセージ行に「ステータスは reply・design・design_review・implement・impl_review・pending・done のどれかを指定してください」と出す
- API でも同じ文を返す
- 入力補完の候補と絞り方は下の「ステータスの候補」、コマンド行の補完の見せ方は `features/buffer-ui.md`「コマンド行の補完」に従う
- 会話の画面では、`:merge` でマージ承認の会話のマージを実行できる。引数と結果は `features/merge-approval.md`「画面 (PC とスマホ)」に従う

### ステータスの候補

`:status` の引数を書いているあいだ、コマンド行は候補のウィンドウを出す。候補は上の表の値を表の順に並べ、1 件ごとに、入れる値 (例: `implement`) を主の文に、カラムの名前 (例: `実装`) を説明に出す。説明には画面の工程の名前は使わない (`design_review` と `design` はどちらも「設計」になる)。

- 打った文字で絞る。大文字と小文字を区別せず、値に打った文字を含む候補を残す。値が打った文字で始まるものを先に、ほかを後に置き、それぞれ上の表の順に並べる
- 打った文字が空のときは、表の順にすべての候補を並べる
- 候補が 0 件のときは、ウィンドウを出さない
- 候補の行のクリックと Tab は値を引数に入れてウィンドウを閉じ、Enter は値を引数に入れてコマンドを実行する。詳しいキーは `features/buffer-ui.md`「コマンド行の補完」に従う

### AI が知らせる工程

会話の AI は、アプリのツール `report_conversation_stage` で工程を知らせる。知らせる値は `reply` / `design` / `design_review` / `implement` / `impl_review` / `merge_approval` / `done` とする。`merge_approval` は、実装と検証が終わったあとに証跡を会話に並べて知らせる (`features/merge-approval.md`)。
設計の AI が `complete_design` で知らせた完了をランナーが受け付けると、元の会話に設計完了 (`design_completed`) を書く。このとき、手動で設定した印 (`stage_manual`) を外す。実装先を作るときには、その会話にも最初の工程として実装を記録する。設計完了はアプリが確定する値で、以下の報告ツールには渡せない (`features/design-implementation.md`「作成と配達の順」)。

決定: PR より前の工程と完了の知らせは AI がツールで知らせる
理由: 設計・実装・レビューは会話の中で進み、依頼された作業全体のゴールを達成したかどうかも会話の外からは分からない。PR と merge 済みはアプリが GitHub の PR から確かめられる。スキルの名前や手順の番号にアプリが頼らないので、どのスキルで進めても同じに記録できる
採らなかった案: ツールの使い方から推定する (実装の途中で設計書を直すと設計に戻るなど、誤った工程が出る)。呼んだスキルの名前と工程の対応を設定に持つ (設定が増え、スキルの中での工程の移り変わりは分からない)。完了を専用のツールにする (ツールの登録と検査が増える。`report_conversation_stage` は工程の値を 1 つ受け取るだけなので、`done` を足すほうが小さい)

| `conversations.stage` | 画面の工程 | 工程の分類 | AI が知らせる場面 |
| --- | --- | --- | --- |
| 空 (`null`) | 応答 | 応答 | まだ知らせていない。開き直した後 |
| `reply` | 応答 | 応答 | 設計や実装をやめて、質問への回答や調査だけに戻った |
| `design` | 設計 | 設計 | 設計書を書き始めたか、設計の相談を始めた |
| `design_review` | 設計レビュー | 設計 | 設計のレビューを始めた (開発者の確認待ちを含む) |
| `implement` | 実装 | 実装 | 設計から実装を引き継いだ。またはソースコードやテストを変え始めた |
| `impl_review` | 実装レビュー | 実装 | 変更のレビューを始めた |
| `merge_approval` | マージ承認 | マージ承認 | 実装と検証が終わり、証跡を会話に並べて merge の承認を待つ |
| `done` | 完了 | 完了 | 依頼された作業全体のゴールを達成したことを確かめた |
| `pending` | ペンディング | ペンディング | 開発者が `:status pending` で設定する (AI は知らせられない) |

- 空と `reply` は、どちらも応答として扱う。比べるときは空を `reply` と読み替える
- `done` は、依頼全体のゴールを達成したと AI が確かめたときに知らせる。変更をコミットして依頼どおりに反映し、開発者の選択や確認を待つことが残っていないときである。1 件の PR が merge されただけのとき、作業の途中、案を出して開発者の選択を待っているときは知らせない。質問への回答だけの会話では知らせない。設計の完了は `complete_design` で知らせ、`done` は使わない
- `done` のあとに同じ会話で別の作業を頼まれると、アプリが工程を応答に戻す (下の「完了かペンディングかマージ承認の会話への開発者の入力」)。AI は、その作業の工程 (`design` や `implement` など) を知らせる。AI が完了を呼び忘れたときは、開発者が会話で指示して `done` を知らせさせる
- `report_conversation_stage` と `report_pull_request` は、どちらも開発者に許可を確かめずに実行する (`features/conversation.md`「AI に渡すツール」)
- `report_conversation_stage` と `report_pull_request` は、開発者が始めた会話 (`chat`) にだけ渡す。ツールの登録で会話の種類を `chat` に限る (`features/conversation.md`「会話の種類ごとに渡すツール」)
- ツールの入力は `stage` (上の表の空以外の値) と、任意の `issues` (正の整数の配列。重複不可) と、任意の `auto_merge` (真偽値) である。`issues` と `auto_merge` は `merge_approval` のときだけ指定できる
- 表に無い `stage` は、ツールの失敗「工程は reply・design・design_review・implement・impl_review・merge_approval・done のどれかを指定してください」を返し、何も書かない
- `merge_approval` 以外で `issues` や `auto_merge` を指定したときの失敗は、`features/merge-approval.md`「マージ承認を知らせる」に従う
- `done` を受けたら、ランナーは下の「完了の知らせの受け付け」の検査をしてから、「工程の書き込み」に進む。`merge_approval` を受けたら、同じ検査をしてから (`features/merge-approval.md`「マージ承認を知らせる」)、「工程の書き込み」とマージ承認の記録を進める。ほかの値は検査せずに「工程の書き込み」に進む
- 工程が `merge_approval` になり、会話がマージ承認を待つ状態になると、一覧の通知の領域にマージ承認待ちの通知が出る (`features/inbox.md`「通知を出す条件」)
- 工程が `merge_approval` から離れたら、`conversation_merge_approvals` の行と `conversation_merge_queue` の行を消す。契機は AI の知らせ・開発者の入力・手動のステータス・開き直し (工程を空にしたとき、その工程がマージ承認だったとき) である。ただし、列の処理でコンフリクトしたときは承認の行だけを消し、列の行は `resolving_since` を残して残す。この列の行は、工程が `implement` のあいだだけ残す。衝突を解いている最中に `:status` で手動のステータスに変えたときは、列の行を消す。AI が `merge_approval` 以外の工程を知らせたときは、`implement` なら列の行を残し、それ以外なら消す (`implement` を知らせても `resolving_since` は消さない)。列の行を消したときは、列に並んでいるほかの会話にも `merge` の知らせを出す。`merged_at` がある行は残す (`features/merge-approval.md`「マージ承認を知らせる」)
- PR の自動マージの記録 (`conversation_pr_merges`) があるあいだは、AI が `merge_approval` 以外の工程を知らせても、`conversation_merge_approvals` の行を消さない。工程は知らせた値を保存するが、open の PR があるので求められる工程は PR のままである。承認の行は完了のときに使う (`features/merge-approval.md`「PR を出して CI がパスしたらマージする」)

#### 完了の知らせの受け付け

会話の worktree に未コミットの変更か未 push のコミットが残っていれば、ランナーは `done` を記録せず、ツールの失敗を返す。PR を出して CI がパスしたらマージする流れでは、PR が結びついていなければ同じく記録しない。

- 検査するのは、会話が worktree で作業している (`conversations.worktree_id` が空でない) ときだけである。ほかの会話と同じ worktree で作業する会話も検査する。worktree に残る変更は、そこで進めている作業の反映漏れだからである
- その作業ディレクトリ (`conversations.cwd`) で `git --no-optional-locks status --porcelain=v1 -z --untracked-files=all` を実行し、変更のあるパスを数える。数え方は閉じる前の確認と同じで、名前の変更とコピーは 1 件と数える (`features/conversation-lifecycle.md`「閉じる前の確認」)。`--no-optional-locks` は、同じ worktree で AI が動かす git の操作を index のロックで止めないために付ける
- 数えるのは、変更・追加・削除したファイルと、git が追跡していないファイルである。`.gitignore` で無視したファイルは `git status` が出さないので数えない
- 1 件以上あれば、ツールの失敗「作業場所に未コミットの変更が <件数> 件あるので、完了を記録しませんでした (例: <パス>)。変更をコミットして依頼どおりに反映してから、もう一度 done を知らせてください。自分の作業でない変更は、コミットせずに扱いを開発者に確かめてください。開発者が変更を残したまま終えると決めたときは、done を知らせず、会話を閉じるよう開発者に伝えてください。」を返し、何も書かない。例のパスは先頭から 3 件までを `、` で区切って並べる
- 未 push のコミットは、`features/worktree-terminal.md`「消す」の未 push の数え方で数える。merge 済みの PR の先頭のコミットとマージ承認済みのコミットから辿れるコミットは数えないので、squash merge や rebase の後に終わった会話の完了を止めない
- 未 push のコミットが 1 件以上あれば、ツールの失敗「作業場所に未 push のコミットが <件数> 件あるので、完了を記録しませんでした。変更を push するか、マージして既定ブランチに反映してから、もう一度 done を知らせてください。」を返し、何も書かない
- PR を出して CI がパスしたらマージする流れ (`conversation_pr_merges` の行があるとき) では、数える PR (`features/conversation-stage.md`「PR の確認」) が結びついていることも確かめる。結びついていないとき (数える PR が無いか、merge されずに閉じた PR だけのとき) は、ツールの失敗「PR がまだ結びついていないので、完了を記録しませんでした。PR を作って URL を report_pull_request で知らせてから、もう一度 done を知らせてください。」を返し、何も書かない
- 検査は、未コミットの変更、未 push のコミット、PR の結びつきの順に行う。当てはまるものがあれば、後の検査はしない
- ツールの呼び出しを受けてから記録するまでに、開発者の入力 (下の「完了かペンディングかマージ承認の会話への開発者の入力」) を記録することがある。ランナーは呼び出しを受けた時点の会話の記録の最後の `seq` を控え、書くトランザクションの中で、それより後に開発者の入力が無いことを確かめる。入力があれば記録せず、ツールの失敗「完了を確かめているあいだに開発者から新しい入力が届いたので、完了を記録しませんでした。その入力に応えてください。」を返す。検査に最大 10 秒かかるあいだに届いた依頼を、後から書いた完了で消さないためである
- 0 件なら「工程の書き込み」に進む。受けた工程が保存した工程と同じかを比べるのは、この検査の後である。open の PR がある会話でも検査する
- スレッドにはこのツールを渡さないので、スレッドが検査を受けることは無い。元の会話の worktree でスレッドが残した変更は、元の会話の検査で数える
- `git` が失敗したとき (作業ディレクトリが無い、git のリポジトリでない、10 秒で終わらない、出力を読めない) は検査せずに記録する。未 push のコミットを数えるときも同じである。変更の有無が分からないだけで完了を止めないためである。失敗はランナーのログに警告で残す
- 開発者が変更を残したまま作業を終えると決めたときは、会話を閉じる。閉じた会話は工程によらず完了のカラムに出る (`features/inbox.md`「ボードのカラム」)

決定: 会話の worktree に未コミットの変更か未 push のコミットが残っているあいだ、または PR を出して CI がパスしたらマージする流れで PR が結びついていないあいだは、アプリが `done` を受け付けない
理由: AI の完了の知らせは AI の判断だけで決まるので、指示を守らないモデルは作業の途中でも完了を知らせることがある。未コミットの変更と未 push のコミットは、作業が反映されていないことを会話の外から確かめられる数少ない印である。PR を出してマージする流れでは PR を作ることがゴールの一部であり、PR が無いまま完了になると作業の反映先が残る。ツールの失敗で返せば、AI はその番の中で知らせ方を直せる
採らなかった案: 指示文の条件を強めるだけにする (指示を守らないモデルで同じことが起きる)。完了を開発者の承認で確定させる (すべての会話で承認の操作と画面が増える)。未 push のコミットを `git status` の延長の単純な数え方で数える (squash merge の後は、merge 済みのコミットも push していないように見えるので、終わった会話の完了を止める。`features/worktree-terminal.md`「消す」の数え方なら merge 済みの PR とマージ承認済みのコミットを除ける)

決定: 会話が worktree を使わず、プロジェクトの clone で作業しているときは検査しない
理由: clone には開発者自身や別の会話の変更が残ることがあり、その会話と関係のない変更で完了を止めてしまう
採らなかった案: どの会話も作業ディレクトリで検査する (clone の変更が片付くまで、clone で作業する会話を完了にできない)

#### 工程の書き込み

- ランナーは、受けた工程が保存してある工程 (`conversations.stage`) と同じで、会話の `closed_at` が空で、`stage_changed_at` より後に merge された PR が無く、手動で設定した印が付いていなければ、何も書かずに「記録しました」を返す
- 同じ知らせで工程を変えた時刻を書き直さないためである。merge の後に同じ工程を知らせ直したときは時刻を書き直すので、会話の工程は merge 済みから知らせた工程に戻る (下の「会話の工程の決め方」)
- 工程が違うか、`closed_at` が入っているか、手動で設定した印が付いていれば、`conversations.stage` と `conversations.stage_changed_at` (受けた時刻) を書き、`stage_manual` を外して「記録しました」を返す。同じトランザクションで下の「工程の移り変わりの記録」を行う。続けて、知らせ `conversation_parts` (`stage`) を出す (`features/runtime.md`「ランナーからの知らせ」)
- 画面のサーバーは、この知らせを受けると `inbox` の `changed` と、`conversation:<id>` の `changed` (`parts` に `stage`) を出す
- 保存した工程は、別の工程の報告か設計の完了まで保つ。番が始まっても終わっても、AI が止まっても変えない (BR-120)。手動で設定したステータスも、AI の知らせか設計の完了、開発者の入力、開き直しまで保つ
- 閉じても設計完了を含めて保存した工程は消さない。閉じた会話の工程の移り変わりを記録として残すためである。PR は閉じた後も読むので、閉じた後に merge された会話は、カードの段階の行が `merge 済み` に変わる
- 開き直すとき、画面のサーバーは `closed_at` を空にするのと同じトランザクションで、`stage_changed_at` が空か `closed_at` 以前なら `stage`・`stage_changed_at`・`stage_manual` を空にする。開き直しで工程を空にしたとき (その工程がマージ承認だったとき) は、`conversation_merge_approvals` の行と `conversation_merge_queue` の行も消す (`merged_at` がある行は残す)。`conversation_pr_merges` の行も消す。開き直す経路のすべてで同じにする (`features/conversation-lifecycle.md`「開き直す (再開)」)。結びついた PR は外さない
- ランナーが送信を受け付けてから画面のサーバーが開き直すまでに AI が知らせた工程は、`closed_at` より後の時刻で書かれるので消さない
- 工程を空にしたときは、画面のサーバーが `inbox` の `changed` と `conversation:<id>` の `changed` (`parts` に `stage`) を出す

決定: 閉じた会話を開き直すと、AI が知らせた工程を応答に戻す
理由: 閉じた時点で作業は一区切りついている。開き直すのは、多くが続きの相談のためである。実装の続きを頼めば、AI が実装を知らせ直す。PR は GitHub の状態なので、開き直しでは変えない
採らなかった案: 閉じたときの工程を保つ (相談のつもりで開き直した会話が、実装のカラムに戻る)

### 完了かペンディングかマージ承認の会話への開発者の入力

保存した工程が `done` か `pending` の会話に開発者の入力が届くと、ランナーは工程を応答 (`reply`) に戻し、手動で設定した印を外す。保存した工程が `merge_approval` の会話に開発者の入力が届くと、ランナーは工程を `implement` に戻し、手動で設定した印を外し、`conversation_merge_approvals` の行と `conversation_merge_queue` の行を消す。衝突を解いている最中 (工程が `implement` で列の行に `resolving_since` がある) に開発者の入力が届いたときは、`conversation_merge_queue` の行を消し、自動でマージし直さない (`features/merge-approval.md`)。

ただし、PR の自動マージの記録 (`conversation_pr_merges`) があり、開いている PR があるときは、工程を戻さず、承認の行も消さず、自動マージの記録を残して続きを進める。詳しくは `features/merge-approval.md`「PR を出して CI がパスしたらマージする」に従う。開いている PR が無いときは、これまでどおり工程を `implement` に戻し、承認の行と列の行を消す。

定期タスクが届けた指示 (`origin` が `schedule`) を会話の記録に書いたときも、完了かペンディングの会話は応答に、マージ承認の会話は実装に戻し、手動で設定した印を外し、承認の行と列の行を消す。ただし、PR の自動マージの記録があり開いている PR があるときは、工程を戻さず、自動マージの記録も `auto_fixes` も変えない (`features/scheduled-tasks.md`「配達と管理の操作の順」)。

- 開発者の入力は、会話の記録に書いた開発者の発言と、質問への回答 (`answer`) である。開発者の発言は、`user_message` のうち `origin` が `developer`・`queued`・`interrupt`・`stock`・`answer_text` のものを指す。アプリが送る発言 (`origin` が `resume`・`flow`・`finish_proposal`・`question_rewrite`・`implementation`・`delegation`・`merge_conflict`・`child_merged`・`command_stopped`・`pr_merge`・`schedule`) と、止まった AI の再開 (`resumed`) は数えない。定期タスクの指示は、この開発者の入力の一覧には入れず、上の段落の規則で工程を戻す
- 定期タスクの指示は `inputRecorded` を出さないので、題名の仮の題名と要約の対象にしない (`features/conversation.md`「会話の題名」)
- 届く前の指示 (`queued`) は、予約した時点ではなく、会話の記録に書いた時点で数える。届ける前に取り消した指示は数えない
- スレッドに送った入力は、閉じていない元の会話の工程を変えない。閉じた元の会話は、スレッドへの返信で開き直すので、開き直しで応答に戻る (`features/conversation-lifecycle.md`)
- ランナーは入力を会話の記録に書いた後、`conversations.stage` が `done` か `pending` のときは `reply` に、`merge_approval` のときは `implement` にする。`stage_changed_at` を書いた時刻にし、`stage_manual` を外し、`merge_approval` のときは `conversation_merge_approvals` の行を消す。`stage` は開き直しと手動の変更で画面のサーバーも書く列なので、`done`・`pending`・`merge_approval` であることを条件にした更新にする (`features/runtime.md`「書くプロセスの分担」)。`done` から `reply` に戻すときは、同じトランザクションで `conversation_merge_approvals.cleanup_requested_at` を空にする (`features/worktree-terminal.md`「マージが済んだときの片付け」)。`conversation_merge_queue` の行があれば、同じトランザクションで消す (工程が `merge_approval` のときは承認の行も消す)。同じトランザクションで「工程の移り変わりの記録」を行い、知らせ `conversation_parts` (`stage`) を出す。列の行を消したときは、同じプロジェクトで列に並んでいる会話の `merge` の知らせも出す。PR の自動マージの記録があり、開いている PR があるときは、この更新を行わず、`conversation_pr_merges` の `auto_fixes` を 0 に戻し、待ちの理由を空にし、`state` が `merging` でなければ `waiting_ci` にして `merge` の知らせを出す
- 戻した後に AI が新しい作業を始めれば、その工程を知らせる。質問に答えただけで元のゴールが達成されたままなら、AI は番の終わりに `done` を知らせ直す (下の「AI への追加の指示」)。知らせ直さずに番を終えると、会話は要対応に指示待ちとして出る (`features/inbox.md`「一覧のセクション分け」)
- 保存した工程が `done`・`pending`・`merge_approval` のどれでもなく、`conversation_merge_queue` の行も無ければ何もしない。手動で設定した `design`・`implement` なども対象にしない。設計完了 (`design_completed`) も対象にしない。設計完了は AI の知らせではなく、開発者が承認した設計の完了をアプリが受け付けて書く値だからである
- open の PR がある会話では、手動で設定した印が付いていなければ会話の工程は PR のままである。保存した工程は応答になるので、その後に PR がすべて merge されると、AI が完了を知らせ直すまで merge 済みになる
- 閉じた会話に送った入力も同じに扱う。開き直しは `closed_at` より後に書いた工程を消さないので、どちらの順で書いても工程は応答になる。設計完了の会話も、閉じてから送れば開き直しで応答に戻る。閉じていない設計完了の会話は、入力では戻らない
- 開発者が入力を取り消しても、工程は完了かペンディングに戻さない

決定: 完了かペンディングの会話に開発者の入力が届いたら、アプリが工程を応答に戻す
理由: 完了かペンディングの会話に開発者が依頼を送るのは、作業が残っているか、次の作業を頼むときである。AI が工程を知らせ直さないと、会話は完了かペンディングのカラムに残り、作業中だと一覧から分からない。応答に戻しておけば、AI が知らせ直すまでのあいだも、作業中の会話として一覧に出る
採らなかった案: 指示文で AI に知らせ直させるだけにする (知らせ忘れると完了かペンディングのカラムに残る)。番の始まりで戻す (開発者の入力の無い再開でも完了やペンディングが消える)

### AI が知らせる PR

会話の AI は、PR を作ったら、アプリのツール `report_pull_request` でその URL を知らせる。アプリは知らされた PR を会話に結びつける。

決定: 会話が作った PR は、AI が URL を知らせて結びつける。会話の worktree のブランチの PR も、アプリが自分で探して結びつける
理由: `/dev-impl` のように、会話のブランチとは別の worktree で issue ごとに PR を作るスキルがある。ブランチだけを見ると、その PR が分からない。逆に、AI が知らせ忘れても、会話のブランチの PR は拾える
採らなかった案: 会話のブランチの PR だけを見る (別の worktree で作った PR の工程が分からない)。AI の知らせだけで結びつける (知らせ忘れた PR が工程に出ない)

- 入力は `url` (GitHub の PR の URL。形は `https://github.com/<owner>/<repo>/pull/<番号>`) だけである。末尾の `/` と、`#` からあとと `?` からあとは除いて読む
- 形が違えば、ツールの失敗「GitHub の PR の URL を指定してください (例: https://github.com/owner/repo/pull/12)」を返し、何も書かない
- 同じ会話に同じ URL が結びついていれば、何も書かずに「記録しました」を返す。ただし、その PR が merge されずに閉じた状態 (`state` が `closed`) なら、すぐに読み直す。GitHub で開き直した PR を、AI が知らせ直せば工程に戻すためである。GitHub に PR が無いと返されて数えないようにした PR (`state` が `not_found`) も、読み直さず数えないまま返す
- 結びついていなければ、`conversation_pull_requests` に 1 行足し (`source` は `reported`、`number` は URL の番号、状態の列は空)、「記録しました」を返す。続けて、その PR をすぐに確かめる (下の「PR の確認」)
- AI が誤った URL を知らせ、GitHub にその PR が無いときは、その PR の行を残したまま数えない (`state` は `not_found` にして、工程にも件数にも数えない)。開発者が正しい PR の URL を伝えて知らせてと言ったときは、AI が `report_pull_request` で知らせ直す。新しい URL は別の行として結びつき、すぐ読まれて会話の工程が PR になる。間違った URL の行は数えないまま残る。開発者が結びつけを外す操作は作らない
- 別のリポジトリの PR も結びつける。会話が別のリポジトリに PR を作ることがあるためである
- 同じ PR を 2 つの会話が知らせたら、どちらの会話にも結びつける

### PR の確認

アプリは、会話に結びついた PR と、会話のブランチの PR を `gh` で読み、`conversation_pull_requests` に保存する。取得はランナーが行う。

取得の契機:

| 契機 | 読むもの |
| --- | --- |
| AI が PR を知らせた | 知らせた PR |
| 会話の番が終わった | その会話のブランチの PR (下の「ブランチの PR を探す」) と、その会話の open の PR |
| 60 秒ごと | 状態が open の PR と、まだ一度も読めていない PR (`state` が空) のすべて、および `conversation_pr_merges` の行がある会話。会話が閉じていても読む |
| ランナーが起動した | 60 秒ごとと同じ |

- 同じ PR の取得が動いているあいだに次の契機が来たら、重ねて動かさず、その取得の結果を使う
- 解除したプロジェクト (`projects.removed_at` がある) の会話の PR は読まない
- merge 済みと、merge されずに閉じた PR は、一度読めたらもう読まない。GitHub に PR が無いと返された PR も、以後は読まない

PR を読む:

```bash
gh pr view <url> --json url,number,state,isDraft,reviewDecision,reviewRequests,mergedAt,headRefOid,mergeable,statusCheckRollup
```

- 作業ディレクトリはプロジェクトのディレクトリとする
- 読めたら、`state` (`OPEN` / `MERGED` / `CLOSED` を小文字で)・`is_draft`・`review_decision` (空なら空)・`review_requested` (`reviewRequests` が 1 件以上なら真。Code Owner の自動の依頼 (`asCodeOwner` が真) も含む)・`mergeable` (`MERGEABLE` / `CONFLICTING` / `UNKNOWN` を小文字で)・`checks` (下の表)・`merged_at`・`head_commit` (`headRefOid`)・`number`・`fetched_at` を書き、`fetch_error` を空にする
- 読めなければ、前に読めた値を残し、`fetch_error` に `gh` の標準エラーの 1 行目を書く。次の契機で読み直す
- GitHub が PR が無いと返したら (標準エラーが `Could not resolve to a PullRequest` を含む)、`state` を `not_found` にして数えなくし、以後は読まない。誤った URL を知らせた会話が、PR の工程に残り続けないためである。`not_found` は、merge されずに閉じた `closed` とは分ける。閉じた PR を AI が知らせ直したときは読み直すが、存在しない PR は読み直さないためである
- PR の行を足したとき、または PR の値か `fetch_error` を書いたあとに求め直した会話の工程か、いちばん遠い PR の段階 (下の「PR の段階」) が変わったときは、知らせ `conversation_parts` (`pull_requests`) を出す。画面のサーバーは `inbox` の `changed` と、`conversation:<id>` の `changed` (`parts` に `stage`) を出す。開いている会話の作業中の表示の工程も読み直させるためである
- PR の確認のたび (60 秒ごとと番の終わり) と、開始・再開・開発者の入力のあと、AI が止まった・失敗した合図のあとに、`features/merge-approval.md`「PR を出して CI がパスしたらマージする」の処理を動かす

`checks` の決め方: `statusCheckRollup` の行を、検査の名前 (`CheckRun` は `workflowName` と `name` の組、`StatusContext` は `context`) ごとに 1 行へ絞ってから見る。残すのは `startedAt` がいちばん新しい行で、`startedAt` の無い行と、`startedAt` がゼロ時刻 (`0001-01-01T00:00:00Z`) の行はまだ始まっていない行として扱い、あればそれを残す。失敗した検査をやり直したとき、前の失敗の行で CI 失敗と出さないためである。

| 検査の行 | `checks` |
| --- | --- |
| 行が無い | `none` |
| 終わっていない行がある (`CheckRun` の `status` が `COMPLETED` でない、`StatusContext` の `state` が `PENDING` か `EXPECTED`) | `running` |
| 失敗した行がある (`conclusion` が `FAILURE`・`CANCELLED`・`TIMED_OUT`・`ACTION_REQUIRED`・`STARTUP_FAILURE`、`state` が `FAILURE`・`ERROR`) | `failed` |
| 上に当たらない | `passed` |

表は上の行から順に当てはめる。

ブランチの PR を探す:

- 会話が worktree を作業ディレクトリにしていて (`conversations.worktree_id` がある)、その worktree のブランチがプロジェクトの既定ブランチでないときだけ探す
- `gh pr list --head <ブランチ> --state all --json url,number,createdAt --limit 5` をプロジェクトのディレクトリで実行する。返った PR のうち、会話を始めた時刻 (会話の最初の記録の `created_at`) より後に作られ、会話にまだ結びついていないものを、`source` が `branch` の行として足す。足した PR はすぐに読む
- 会話を始めた時刻より前に作られた PR は結びつけない。同じ名前のブランチを使い回した worktree で、過去の PR が新しい会話に結びつかないようにするためである
- `gh pr list` が失敗したら、ランナーのログに残し、次の番の終わりに探し直す
- 例外として、DESIGN.md「会話の工程と PR の表を足す移行」を当てたあとの最初の起動では、閉じていない会話のすべてについて 1 回だけ探す。移行で工程を実装に戻した会話が、番の終わりを待たずに PR の工程に戻るようにするためである
- 探すのは番の終わりだけである。番の終わりのたびに全部の会話のブランチを GitHub に問い合わせないためである

決定: open の PR は 60 秒ごとに読む
理由: CI の終わりとレビューの返事は、AI の番と関係なく起きる。CI が失敗したカードを要対応へ移すのに、開発者が会話を開くまで待たせない。open の PR が 20 件あっても 1 時間に 1,200 回で、GitHub の API の上限 (1 時間に 5,000 回) に収まる
採らなかった案: 番の終わりだけ読む (CI が失敗しても、カードが PR のカラムに残る)。GitHub の webhook で受ける (Mac Studio を外から届く場所に置く必要がある)

### PR の段階

保存した PR を、次の表で段階に分ける。表は上の行から順に当てはめる。

| PR の値 | 段階 | 画面の文 | 順 |
| --- | --- | --- | --- |
| `state` が空で、`fetch_error` がある | 読めない | `PR を読めません` | 0 |
| まだ一度も読めていない | 確認中 | `確認中` | 3 |
| `state` が `closed` か `not_found` | 数えない | — | — |
| `state` が `merged` | merge 済み | `merge 済み` | 9 |
| `is_draft` が真 | draft | `draft` | 1 |
| `mergeable` が `conflicting` | コンフリクト | `コンフリクト` | 2 |
| `checks` が `failed` | CI の失敗 | `CI の失敗` | 3 |
| `checks` が `running` | CI の実行中 | `CI の実行中` | 4 |
| `review_decision` が `CHANGES_REQUESTED` | 変更を求められた | `変更の依頼あり` | 5 |
| `review_requested` が真 | レビュー依頼中 | `レビュー依頼中` | 7 |
| `review_decision` が `REVIEW_REQUIRED` | レビューの依頼が要る | `レビューの依頼が要る` | 6 |
| 上に当たらない | merge 待ち | `merge 待ち` | 8 |

- 「順」は merge までの遠さで、小さいほど遠い。会話に PR が複数あるとき、カードには順がいちばん小さい PR の段階を出す (`features/inbox.md`「カードの中身」)。順が同じ PR が複数あれば、番号の小さい PR を出す
- 「レビューの依頼が要る」は、`reviewDecision` が `REVIEW_REQUIRED` で `review_requested` が偽の PR、つまりまだ誰にもレビューを依頼していない PR である。開発者が依頼するまで進まないので、待ちの段階にしない
- `reviewDecision` は `gh pr view` が返す値で、GitHub が「マージにコードレビューが要る状態」かどうかを保護や rulesets も含めて決めている。保護の有無を別の API で確かめる実装はしない
- `reviewRequests` に Code Owner の自動の依頼 (`asCodeOwner` が真) が入っているときも `review_requested` を真として扱う。追加の API は呼ばない
- 「確認中」は、知らせた直後で `gh` の結果がまだ無い PR である。一度も読めないまま取得に失敗した PR は「読めない」になる。読めない PR の会話は、AI が止まると要対応に出る (`features/inbox.md`「一覧のセクション分け」)。URL の誤りや `gh` の認証切れに、開発者が気づけるようにするためである

### 会話の工程の決め方

会話の工程は、手動で設定した印 (`stage_manual`) と、保存した工程 (AI の報告、設計完了、手動のステータス) と、数える PR から、次の表で求める。数える PR は `state` が `closed` でも `not_found` でもない PR である。表は上の行から順に当てはめる。

| 手動で設定した印 | 数える PR | 保存した工程 | 会話の工程 |
| --- | --- | --- | --- |
| あり | 問わない | 問わない | 保存した工程 (空なら応答) |
| なし | merge 済みでない PR が 1 件以上ある | 問わない | PR |
| なし | 1 件以上あり、すべて merge 済み | `done` か `design_completed` | 保存した工程 |
| なし | 1 件以上あり、すべて merge 済み | `stage_changed_at` が、いちばん新しい `merged_at` より後 | 保存した工程 |
| なし | 1 件以上あり、すべて merge 済み | 上に当たらない | merge 済み |
| なし | 無い | 問わない | 保存した工程 (空なら応答) |

| 会話の工程 | 工程の分類 |
| --- | --- |
| 応答 | 応答 |
| 設計・設計レビュー | 設計 |
| 実装・実装レビュー | 実装 |
| マージ承認 | マージ承認 |
| PR・merge 済み | PR |
| ペンディング | ペンディング |
| 設計完了・完了 | 完了 |

- 工程の分類は、一覧のカラムの決まり (`features/inbox.md`「ボードのカラム」) に使う

決定: open の PR がある会話は、AI の知らせによらず PR の工程にする
理由: PR を作った後の作業は、多くがレビューの指摘や CI の失敗を直すことで、PR を merge するための作業である。AI が実装を知らせ直すたびにカードが実装のカラムへ戻ると、PR が残っていることが一覧から見えなくなる
採らなかった案: AI が知らせた工程を優先する (PR を直すたびに、PR のカラムと実装のカラムを行き来する)

決定: 手動で設定したステータスは、open の PR があってもそのステータスの工程にする
理由: 開発者が会話をペンディングに置くなど、作業の流れとは別に会話を整理したい場面がある。PR の状態はカードの段階の行に残すので、PR を見失うことはない
採らなかった案: open の PR があるあいだは PR の工程のままにする (PR が merge か close されるまでペンディングに置けない)

決定: PR がすべて merge されても、AI が完了を知らせるか開発者が完了を指定するまでは完了にしない
理由: 1 回の会話で複数の issue や作業を進めることがあり、PR が merge されただけでは依頼全体が終わったか分からない。merge 済みのあいだは PR のカラムに残し、AI が番を終えていれば完了を忘れているので要対応に出す (`features/inbox.md`「一覧のセクション分け」)
採らなかった案: PR がすべて merge されたら完了にする (複数 issue の途中で完了のカラムへ移り、次の作業が完了のカラムに隠れる)。merge のあとに AI が工程を知らせ直すまで完了にしない (AI は工程が変わっていないので知らせ直さない)。アプリが merge 後の既定ブランチの CI を待つ (既定ブランチの CI を見張る仕組みを新しく作る必要があり、複数の issue のどれで完了にするかも決まらない)

決定: PR がすべて merge された後に AI が工程を知らせたら、その工程にする
理由: 同じ会話で次の作業を頼むことがある。merge 済みのまま残すと、次の作業の設計や実装が PR のカラムに隠れる

決定: 保存した工程が `done` か `design_completed` なら、PR の merge より前の知らせでも、すべての PR が merge された後にその工程にする
理由: 完了や設計完了を知らせたあとに PR が merge されても、完了したことを取り消さない。PR が open のあいだに完了や設計完了を知らせた場合は、open の PR を優先する

### 工程の移り変わりの記録

会話の工程 (上の「会話の工程の決め方」で求めた値) が変わるたびに、`conversation_stage_events` に 1 行足す。

- 足すのは、AI の工程の知らせや設計完了を書いたとき、手動のステータスを書いたとき、PR の行を足したとき、PR の確認で PR の値か `fetch_error` を書いたときである。書いた後に会話の工程を求め直し、最後に記録した工程と違えば、同じトランザクションで 1 行足す。記録がまだ無い会話では、応答と比べる
- `seq` は、同じトランザクションの中で、その会話の行の最大値 + 1 (行が無ければ 1) とする
- きっかけは、AI の工程の知らせと設計完了の確定が `report`、手動のステータスの変更が `manual`、PR の行の追加と PR の確認が `pull_request`、開き直しが `reopen`、完了かペンディングかマージ承認の会話への開発者の入力が `input`、マージの操作 (成功なら `done`、コンフリクトなら `implement`) が `merge` である
- 行は、会話の ID・求めた工程 (`reply` / `design` / `design_review` / `implement` / `impl_review` / `merge_approval` / `done` / `pending` / `design_completed` / `pr` / `merged`)・時刻・きっかけ (`report` / `manual` / `pull_request` / `reopen` / `input` / `merge`) を持つ
- 手動のステータスの変更では、画面のサーバーが同じトランザクションで行を足す。求めた工程が変わらないときは足さない
- 開き直しで保存した工程を空にしたときも、求め直して変わっていれば足す
- この記録を読む画面と API は、本書では作らない

決定: 工程の移り変わりを、読む機能より先に記録する
理由: 工程ごとの時間と差し戻しの回数は、あとから会話の記録だけでは求められない。統計の画面を作るときに、それより前の会話の分も数えられるようにする
採らなかった案: 統計の画面を作るときに記録を始める (それまでの会話が数えられない)

### AI への追加の指示

ランナーは、開発者が始めた会話の実行を開くときだけ、次の文を追加の指示として渡す (`features/conversation.md`「AI の実行の設定」)。

```text
この会話の工程を、mcp__mantra__report_conversation_stage で知らせてください。アプリは、この工程で一覧のどのカラムにこの会話を出すかを決めます。
- 設計書を書き始めるか、設計の相談を始めたら design、設計のレビューを始めたら design_review
- ソースコードやテストを変え始めたら implement、変更のレビューを始めたら impl_review
- 実装と検証が終わり、証跡 (画面のスクリーンショットと API の実行結果) を会話に並べて merge の承認を待つときは merge_approval を知らせてください。対象の issue があれば issues に番号を渡してください。マージと issue の close はアプリが行います。マージの衝突を解いたあと、振る舞いやテストを変えておらず証跡も取り直さないときは、merge_approval を auto_merge: true で知らせると、開発者の承認を待たずにマージし直します
- 設計や実装をやめて、質問への回答や調査だけに戻ったら reply
- 依頼された作業全体のゴールを達成したことを確かめたら done を知らせてください。変更をコミットして依頼どおりに反映し (PR の作成や merge など)、開発者の選択や確認を待つことが残っていないときだけです。複数の issue などを頼まれたときは、すべてが終わってから知らせてください。1 件の PR が merge されただけのとき、作業の途中、案を出して開発者の選択を待っているときは知らせないでください。質問への回答だけの会話では done を知らせないでください。設計の完了は mcp__mantra__complete_design で知らせてください。
- 会話の worktree に未コミットの変更か未 push のコミットが残っていると、アプリは done を受け付けません。PR を出して CI がパスしたらマージする流れでは、PR を結びつけるまで done を受け付けません。自分の作業でない変更は、コミットせずに扱いを開発者に確かめてください。開発者が変更を残したまま終えると決めたときは、done を知らせず、会話を閉じるよう開発者に伝えてください。
- done のあとに開発者から新しい入力が届くと、アプリは工程を応答に戻します。新しい作業を始めたら、その工程を知らせてください。質問に答えただけで、依頼された作業全体のゴールが達成されたままなら、番の終わりに done を知らせ直してください。
- 工程が変わらないあいだは、知らせ直さないでください。作業の途中で寄り道の質問に答えるときも、工程は変えないでください。
PR を作ったら、そのたびに URL を mcp__mantra__report_pull_request で知らせてください。PR からあとの工程は、アプリが GitHub で確かめます。PR がすべて merge されても、done を知らせるまでは PR のカラムに merge 済みで残ります。
PR の URL が間違っていたら、その PR はアプリが数えません。開発者が正しい PR の URL を伝えて知らせてと言ったときは、mcp__mantra__report_pull_request で知らせてください。
```

## API

共通の規約 (接続範囲、エラーの形) は DESIGN.md「横断規約」の「接続範囲」と「エラー応答」に従う。

### PUT /api/conversations/:id/status

会話のステータスを手動で変える。画面のサーバーが受け付け、`conversations` と `conversation_stage_events` を 1 つのトランザクションで書く。

```json
{ "status": "pending" }
```

- `status` は `reply`・`design`・`design_review`・`implement`・`impl_review`・`pending`・`done` のどれかとする
- 応答は 200 で `{ "status": "<指定した値>" }` を返す
- 失敗:
  - 本文が読めないか、`status` が上の値でない: 400 `invalid_input`、`message` は「ステータスは reply・design・design_review・implement・impl_review・pending・done のどれかを指定してください」
  - 会話が無い: 404 `not_found`、`message` は「会話が見つかりません。」
  - スレッド (`kind` が `thread`): 400 `invalid_input`、`message` は「スレッドのステータスは変えられません」
  - 閉じた会話 (`closed_at` がある): 409 `conflict`、`message` は「閉じた会話のステータスは変えられません。開き直してから変更してください」
- 成功したら、知らせ `conversation_parts` (`stage`) を出し、画面のサーバーが `inbox` の `changed` と `conversation:<id>` の `changed` (`parts` に `stage`) を出す (`features/runtime.md`「配信」)。通知の判定は、一覧を読み直すときの既存の規則に従う

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 工程の値と分類 (`merge_approval` と分類 `merge` を足す)、記録のきっかけの値 (`manual` と `merge` を足す)、手動で設定した印を含む会話の工程の決め方、ステータスの候補の表 | ドメイン | `src/shared/activity/stage.ts` | 足す |
| マージ承認の知らせの検査と記録 (マージの操作は features/merge-approval.md「実装の配置」) | アダプター (MCP) | `src/runner/modules/conversation/adapter/stage-tool.ts` | 足す |
| PR の段階の決め方と、検査の行から `checks` を決めること、`mergeable` が `conflicting` の段階 | ドメイン | `src/shared/pull-request/pr-stage.ts` | 足す |
| `report_conversation_stage` の値と `issues` と `auto_merge` の検査、完了とマージ承認の知らせの受け付けの検査、記録 → conversations, conversation_stage_events, conversation_merge_approvals, conversation_merge_queue | アダプター (MCP) | `src/runner/modules/conversation/adapter/stage-tool.ts` | 足す |
| 完了を書くトランザクションの中で、控えた `seq` より後の開発者の入力を確かめる → conversations, conversation_stage_events | ユースケース | `src/runner/modules/pull-request/usecase/watch-pull-requests.ts` | 足す |
| 控えた `seq` より後の開発者の入力の有無を読む → conversation_events | アダプター (Repository) | `src/runner/modules/pull-request/adapter/sqlite-pull-request-store.ts` | 足す |
| 会話の worktree で `git --no-optional-locks status --porcelain=v1 -z --untracked-files=all` を実行し、閉じる前の確認と同じ数え方で、未コミットの変更の件数と先頭のパスを返す | アダプター | `src/runner/modules/conversation/adapter/worktree-changes.ts` | 作る |
| `git status` の出力から変更のあるパスを読む (閉じる前の確認とランナーで共有する。`src/server/modules/conversation/domain/closing-summary.ts` の読み取りを移す) | ドメイン | `src/shared/conversation/uncommitted-paths.ts` | 足す |
| 追加の指示の文 | ドメイン | `src/runner/modules/conversation/domain/stage-instructions.ts` | 足す |
| `report_pull_request` の URL の検査と結びつけ → conversation_pull_requests | アダプター (MCP) | `src/runner/modules/pull-request/adapter/pull-request-tool.ts` | 作る |
| `gh pr view` と `gh pr list --head` の実行と応答の読み取り (`mergeable` を含む)、`gh pr merge --squash` の実行 | アダプター | `src/runner/modules/pull-request/adapter/gh-pull-requests.ts` | 足す |
| 取得の契機、重ねない制御、保存、工程の求め直し、知らせ、PR の確認のたび (60 秒ごとと番の終わり) と開始・再開・開発者の入力・AI が止まった合図のあとの PR の自動マージの処理の呼び出し → conversation_pull_requests, conversation_stage_events | ユースケース | `src/runner/modules/pull-request/usecase/watch-pull-requests.ts` | 足す |
| 完了かペンディングの会話への開発者の入力で工程を応答に戻し、マージ承認の会話への開発者の入力で工程を実装に戻し、手動で設定した印を外すことと、その記録。PR の自動マージ中で開いている PR があるときは工程を戻さず、自動マージの記録を残して続ける。列の行の削除 (衝突を解いている最中の入力も含む) → conversations, conversation_stage_events, conversation_merge_approvals, conversation_merge_queue | ユースケース | `src/runner/modules/pull-request/usecase/watch-pull-requests.ts`、`src/runner/modules/pull-request/adapter/sqlite-pull-request-store.ts` | 足す |
| AI の工程の知らせで手動で設定した印を外し、同じ値でも書き直すこと → conversations, conversation_stage_events | ユースケース | `src/runner/modules/pull-request/usecase/watch-pull-requests.ts` | 足す |
| 表の読み書き (`mergeable` を含む) → conversation_pull_requests, conversation_stage_events | アダプター (Repository) | `src/runner/modules/pull-request/adapter/sqlite-pull-request-store.ts` | 足す |
| 設計完了を書くときに手動で設定した印を外すこと → conversations, conversation_stage_events | アダプター (Repository) | `src/runner/modules/conversation/adapter/implementation-store.ts` | 足す |
| 番の終わりと起動と 60 秒ごとの契機、開発者の入力を記録したときの契機、ツールの登録の配線 | 配線 | `src/runner/app.ts` | 足す |
| 開き直しで工程と手動で設定した印を空にするときの記録と、マージ承認だったときの承認の行と列の行の削除 → conversations, conversation_stage_events, conversation_merge_approvals, conversation_merge_queue | アダプター (Repository) | `src/server/modules/conversation/adapter/repository.ts` | 足す |
| 手動のステータスの検査、更新、工程の移り変わりの記録、マージ承認から離れたときと衝突を解いている最中のときの承認の行と列の行の削除と `merge` の知らせ → conversations, conversation_stage_events, conversation_merge_approvals, conversation_merge_queue | ユースケース | `src/server/modules/conversation/usecase/set-status.ts` | 作る |
| 手動のステータスの更新と工程の履歴の読み書き → conversations, conversation_stage_events | アダプター (Repository) | `src/server/modules/conversation/adapter/repository.ts` | 足す |
| `PUT /api/conversations/:id/status` の API ハンドラ | API ハンドラ | `src/server/modules/conversation/adapter/http.ts` | 足す |
| 手動のステータスのリクエスト・応答のスキーマ | 共有 | `src/shared/conversation/api.ts` | 足す |
| 手動のステータスを変えるクライアントの口 | UI (共有) | `src/front/lib/conversation/api.ts`、`src/front/lib/conversation/types.ts` | 足す |
| `:status` コマンドの登録、引数の検査、対象の会話の解決、成功のメッセージ | UI | `src/front/lib/conversation/status-command.ts` | 作る |
| `:status` コマンドの配線 | UI | `src/front/desktop.tsx` | 足す |
| コマンドの引数の補完を返す口と、コマンド行の補完の規則 | UI (土台) | `src/front/buffer/commands.ts`、`src/front/buffer/command-completion.ts` | 足す |
| コマンド行の補完のウィンドウとキー | UI (土台) | `src/front/buffer/CommandLine.tsx` | 足す |
| 開発者の入力の記録の知らせ (`inputRecorded`) のうち、`user_message` (上の `origin`) と `answer` だけを完了かペンディングの会話を戻す処理に渡し、`resumed` を除く | 配線 | `src/runner/app.ts` | 足す |
| 表の定義と移行 (`conversations.stage_manual` を足す) | インフラ | `src/shared/db/schema.ts` | 足す |
| ステータスの変更と候補の単体テスト、コマンドと API の結合テスト | テスト | `src/shared/activity/stage.test.ts`、`src/server/modules/conversation/adapter/http.test.ts`、`src/front/buffer/CommandLine.test.tsx` | 足す |
| `:status` コマンドの単体テスト | テスト | `src/front/lib/conversation/status-command.test.ts` | 作る |

## エッジケースの決定

1. **空・最小データ**: PR も工程の知らせも無い会話の工程は応答である。PR が 1 件だけで一度も読めていなければ、工程は PR で、段階は確認中 (取得に失敗していれば読めない) である。`done` だけを知らせた PR の無い会話は完了である。手動で `pending` にした PR の無い会話はペンディングである。`merge_approval` を知らせた PR の無い会話はマージ承認である
2. **上限・境界値**: 1 つの会話に結びつく PR の数に上限は設けない。`gh pr list --head` は 5 件までを読む。同じブランチに 6 件以上の PR が作られることは無いと見なす。`merged_at` と `stage_changed_at` が同じ時刻なら、`stage_changed_at` が merge より後に当たらない。完了か設計完了の知らせが無ければ merge 済みにする (「より後」に当たらない)
3. **エラー時に利用者へ見えるもの**: `gh` が失敗したら前に読めた値を残す。一度も読めていない PR は、段階の文 `PR を読めません` で出る。失敗の理由の文は画面に出さない。`gh` の認証切れも同じに扱う。完了の知らせの受け付けで `git` が失敗したら、検査せずに完了を記録する。`:status` の引数が足りないか 2 つ以上あるとき、値が表に無いとき、会話が特定できないとき、スレッドのときは、メッセージ行に理由を出す。閉じた会話は、API の `message` をメッセージ行に出す
4. **並行操作・二重実行**: 同じ PR の取得は重ねない。マージ承認の知らせとマージの操作が重なったときは、マージの操作が承認の記録と worktree の状態を確かめてから行う。同じ会話へのマージの要求は 1 つずつ処理する (`features/merge-approval.md`「エッジケースの決定」)。AI の工程の知らせと PR の値の書き込みが同時に来ても、どちらも書いた後に工程を求め直すので、最後に書いた側の求め直しが最新の値になる。手動のステータスの変更と AI の知らせが重なっても、それぞれのトランザクションで書いた後に工程を求め直すので、後に確定した書き込みが残る。記録の行は、最後に記録した工程と違うときだけ足す。open の PR があるあいだに `done` を知らせても、手動で設定した印が無ければ PR の工程のままにする。完了の検査のあいだに開発者の入力が届いたら、完了を記録しない (「完了の知らせの受け付け」)
5. **再表示時の整合**: 一覧と会話の画面は、`inbox` と `conversation:<id>` の `changed` を受けて読み直す。開いていなかった画面は、開いたときに最新の値を読む
6. **表示の寿命**: PR の段階の文は、次に読めた値で変わるまで残る。merge されずに閉じた PR と、GitHub に PR が無いと返された PR は、読めた時点で数えなくなる。`done` は、次に別の工程を知らせるか、開発者の入力が届くか、会話を閉じて開き直すまで残る。手動で設定したステータスは、AI が工程を知らせるか、完了かペンディングの会話に開発者の入力が届くか、会話を閉じて開き直すまで残る
7. **送る前のデータ**: 届く前の指示は、会話の記録に書いた時点で開発者の入力として数え、完了かペンディングを応答に戻す。届ける前に取り消した指示は数えない
8. **状態の移り変わり**: 会話の工程は「会話の工程の決め方」の表で毎回求め、移れない組は無い。`done` のあとに別の工程を知らせると、その工程へ移る。マージ承認の会話に開発者の入力が届くか、コンフリクトすると実装へ移る。マージが済むと完了へ移る。open の PR があるあいだは、手動で設定した印が無ければ `done` を知らせていても PR の工程のままである。開き直しは `done` と `pending` を含む保存した工程を空にし、PR は外さない。完了かペンディングの会話に開発者の入力が届くと応答へ移る。手動で設定したステータスは、AI が工程を知らせるとその工程へ移る
9. **自動で進むこと**: アプリは 60 秒ごとと起動時に PR を読み直す。マージは、開発者が列に並べたときと、AI が `auto_merge: true` を付けて知らせたときにだけ行う。コンフリクトのときと元の会話を `child_merged` で起こすときだけ、会話の AI を始める (`features/merge-approval.md`)。PR を出して CI がパスしたらマージする操作では、開発者がボタンを押したときと、PR の確認で CI の失敗やコンフリクトを見つけたときと、人間の判断待ちのあとに続けるときに AI を動かす。PR が merge 済みなら完了にする。列に並んだままランナーが止まったときは、起動後に列の処理を続ける。読んだ結果で AI を始めたり止めたりはしない。PR がすべて merge されても、アプリは完了にしない。完了は AI が `done` を知らせるか、開発者が `:status done` を実行するか、マージの操作でマージが済んだときに進む。完了かペンディングの会話に開発者の入力が届くと、アプリは工程を応答に戻すが、AI を始めたり止めたりはしない。`:status` も AI を始めたり止めたりはしない
10. **端末と画面をまたぐこと**: 工程と PR の値はサーバーに 1 つだけ持ち、どの端末も同じ値を読む
11. **並びと数え方**: 会話に PR が複数あるときは、段階の順がいちばん小さい PR を代表にし、同じ順なら番号の小さい PR を選ぶ。完了の時刻は、閉じていない会話では `done` と `design_completed` は `stage_changed_at`、閉じた会話では `closed_at` とする。ペンディングの経過も `stage_changed_at` から数える
12. **既存への波及**:
    - `conversations.stage` の既存の値は、DESIGN.md「会話の工程と PR の表を足す移行」で移行する。`review` は `impl_review` に、`pr`・`ci`・`merge` は `implement` に書き換える。PR の工程は、移行のあとの最初の起動で、閉じていない会話のブランチの PR を探して求め直す (「PR の確認」の「ブランチの PR を探す」)。閉じた会話は、AI が知らせ直すまで実装のまま残る
    - 閉じていない会話で、PR がすべて merge 済みのものは、保存した工程が設計完了か、最後の merge より後に工程を知らせた会話を除き、この変更のあと `merge 済み` になる。完了のカラムから PR のカラム (AI が作業を終えていれば要対応の指示待ち) へ移る。最後の merge より後に知らせた工程があれば、その工程のカラムのままになる
    - 移った会話のデータは移行せず、開発者が会話で `done` を知らせるように指示する
    - `report_conversation_stage` の古い値 (`review`・`pr`・`ci`・`merge`) を知らせる AI は、ツールの失敗で新しい値を知る。`done` を知らない実行中の会話は、完了の知らせをしないまま `merge 済み` に残る
    - 完了の知らせの受け付けの検査と、開発者の入力で応答に戻す決まりは、変更の後に届いた知らせと入力にだけ効く。変更の前に完了になった会話は移行しない。未コミットの変更が残る完了の会話も完了のまま残り、開発者が入力を送ると応答に戻る
    - 工程の値で要素や文言を探しているテスト (`src/shared/activity/stage.test.ts`、`src/shared/activity/stage.prop.test.ts`、`src/shared/activity/conversation-stage.test.ts`、`src/runner/modules/conversation/adapter/stage-tool.test.ts`、`src/server/modules/conversation/adapter/stage-reopen.integration.test.ts`、`src/server/modules/conversation/adapter/design-links.integration.test.ts`、`src/runner/modules/pull-request/watch-pull-requests.integration.test.ts`、`src/server/modules/inbox/` の下のテスト) は、新しい値に合わせて直す。`git status` の出力の読み取りを移すので、それを確かめる `src/server/modules/conversation/domain/closing-summary.test.ts` と `closing-summary.prop.test.ts` も、移した先に合わせて直す。`design-links.integration.test.ts` は、設計完了のあとに PR が merge されても `design_completed` のままになる期待値に直す。E2E (`e2e/conversation-stage.spec.ts`) と UI スケッチ (`docs/design/UI_SKETCH.html`) も、完了の知らせで完了のカラムへ移る流れに直す
    - 手動のステータスを足すと、`conversations.stage` を読むクエリと `decideConversationStage` の呼び出しに `stage_manual` を足す。対象は `src/server/modules/inbox/adapter/inbox-repository.ts`、`src/server/modules/conversation/adapter/repository.ts`、`src/runner/modules/pull-request/adapter/sqlite-pull-request-store.ts`、`src/runner/modules/conversation/adapter/implementation-store.ts`、`src/server/modules/conversation/usecase/conversation-progress.ts` である
    - 工程の移り変わりの記録のきっかけに `manual` を足すと、`conversation_stage_events` の行を読む型 (`src/shared/activity/stage.ts`、`src/server/modules/inbox/domain/ports.ts`) と、きっかけの値を確かめるテストを合わせる
    - 一覧のカラムに `pending` を足すと、`src/shared/inbox/schema.ts`、`src/server/modules/inbox/domain/board.ts`、`src/front/components/board/inbox-board.tsx`、`src/front/phone/screens/ListScreens.tsx` のカラムの名前と見出し、`src/front/lib/inbox.test-support.ts` の見本、一覧とプロジェクトの画面のテスト、E2E (`e2e/inbox.spec.ts`) を合わせる。スマホの一覧と切り替えの窓は、セクションの無いペンディングの会話を出さない (`features/phone.md`、`features/switcher.md`)
    - カードに `stageLabel` と `stageChangedAt` を足し、`pullRequests` を手動のステータスのカードにも入れる。カードの形を確かめるテストと見本 (`src/server/modules/inbox/`、`src/front/lib/inbox.test-support.ts`、`src/front/pages/inbox.test.tsx`、`src/front/pages/project.test.tsx`) を合わせる
    - 保存済みの会話には手動で設定した印が無いので、移行では `conversations.stage_manual` を偽で足すだけにする。既存の会話の工程とカラムは変わらない

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-093）AI が設計・設計レビュー・実装・実装レビュー・応答・完了のどれかを知らせると、その会話の工程がその工程になり、一覧のカードが工程のカラムへ移る | 結合 |
| （US-093）AI が作った PR の URL を知らせると、その PR が会話に結びつき、会話の工程が PR になる | 結合 |
| （US-093）AI が知らせなくても、会話の worktree のブランチの PR は番の終わりに会話へ結びつく | 結合 |
| （US-093）会話に結びついた PR がすべて merge されても、完了も設計完了も知らせておらず、merge より後に別の工程も知らせていなければ、会話の工程は merge 済みのままで、カードは完了のカラムへ移らない | 結合 |
| （US-093）AI が依頼された作業のゴールを達成して完了を知らせると、会話の工程が完了になり、カードが完了のカラムへ移る | E2E |
| （US-093）AI が完了を知らせても、会話に open の PR があるあいだは、会話の工程は PR のままである | 単体 |
| （US-093）完了や設計完了を知らせたあとに PR が merge されても、会話の工程は完了や設計完了のままで、カードは完了のカラムに出る | 結合 |
| （US-093）PR が複数ある会話では、merge からいちばん遠い PR の段階が代表になる | 単体 |
| （US-093）merge されずに閉じた PR は、工程と件数に数えない | 単体 |
| （US-093）PR がすべて merge された後に AI が工程を知らせると、その工程に戻る | 単体 |
| （US-093）完了の後に AI が別の工程を知らせると、その工程に戻る | 単体 |
| （US-093）工程が変わるたびに、工程と時刻ときっかけが記録される | 結合 |
| （US-093）会話の worktree に未コミットの変更が残っているあいだに AI が完了を知らせると、ツールの失敗が返り、会話の工程は変わらない | 結合 |
| （US-093）会話が worktree を使わずプロジェクトの clone で作業しているときは、未コミットの変更があっても、AI の完了の知らせが記録される | 結合 |
| （US-093）未コミットの変更を数える git が失敗したときは、AI の完了の知らせが記録される | 結合 |
| （US-093）会話の worktree に未 push のコミットが残っているあいだに AI が完了を知らせると、ツールの失敗が返り、会話の工程は変わらない | 結合 |
| （US-093）merge 済みの PR やマージ承認済みのコミットと同じ変更のコミットは未 push と数えず、AI の完了の知らせが記録される | 結合 |
| （US-093）PR を出して CI がパスしたらマージする流れで PR が結びついていないあいだに AI が完了を知らせると、ツールの失敗が返り、会話の工程は変わらない | 結合 |
| （US-093）完了の会話に開発者が発言か質問への回答を送ると、会話の工程が応答に戻る | 結合 |
| （US-093）PR が無いか、PR がすべて merge 済みの完了の会話に開発者が発言を送ると、カードが完了のカラムから出る | 結合 |
| （US-093）完了の会話で、止まった AI を再開したときと、アプリが発言を送ったときは、会話の工程は完了のままである | 結合 |
| （US-093）完了を確かめているあいだに開発者の入力が届くと、AI の完了の知らせは記録されない | 結合 |
| （US-093）会話の画面で `:status implement` を実行すると、その会話のステータスが実装になり、一覧のカードが実装のカラムへ移る | 結合 |
| （US-093）一覧のボードでカーソルを置いたカードの会話と、左のツリーでフォーカスした会話の行は、`:status` でその会話のステータスを変えられる | 結合 |
| （US-093）`:status` のあとに空白と文字を打つと、ステータスの候補が入力補完で出て、候補には値とカラムの名前が表示される | 単体 |
| （US-093）`:status` の候補を ↑ / ↓ と Ctrl+n / Ctrl+p で選び、Enter で実行するか Tab で引数に入れると、候補の値が使われる | 単体 |
| （US-093）`:status` に指定できない値を書くと、エラーのメッセージが出てステータスは変わらない | 結合 |
| （US-093）閉じた会話やスレッドで `:status` を実行すると、エラーのメッセージが出てステータスは変わらない | 結合 |
| （US-093）スレッドや会話の無い画面で `:status` を実行すると、ステータスを変えられないというエラーのメッセージが出る | 単体 |
| （US-093）手動で変えたステータスは、AI が次に工程を知らせると AI の知らせた工程に変わる | 結合 |
| （US-093）手動でステータスを変えると、工程と時刻ときっかけ `manual` が記録される | 結合 |
| （US-093）AI が `merge_approval` を知らせると、会話の工程がマージ承認になり、工程の履歴のきっかけが `report` で記録される | 結合 |
| （US-093）マージが済むと、工程が完了になり、工程の履歴のきっかけが `merge` で記録される | 結合 |
| （US-093）マージ承認の会話に開発者が指摘を送ると、工程が実装に戻り、マージ承認の記録と列の行が消える | 結合 |

- 結合は本物の SQLite と `gh` の偽物で確かめる。60 秒ごとの契機は時計を差し替えて進める
- 手動のステータスの結合テストは、本物の SQLite で `PUT /api/conversations/:id/status` を呼び、一覧の取得と工程の履歴を確かめる。画面のサーバーの API と配信は、テストで本物の配信の口に差し替えて確かめる
- 完了の知らせの受け付けは、一時ディレクトリに作った本物の git のリポジトリを会話の worktree にして確かめる
- 追加の指示の文はテストで固定しない。AI がその文に従うかはモデルにより、アプリのテストでは確かめられないためである。指示文を渡すこと自体は既存の「AI の実行の設定」のテストが確かめる
- E2E は、`gh` の偽物が返す PR を open から merged に替えただけでは完了のカラムへ移らず、AI が完了を知らせると完了のカラムへ移ることを確かめる

E2E 対象動線: （US-093）AI が依頼された作業のゴールを達成して完了を知らせると、会話の工程が完了になり、カードが完了のカラムへ移る
