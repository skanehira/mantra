# 会話の工程と PR

- 種別: 機能設計書
- 対象 UC: UC-011 (docs/design/USECASES.md)

## 何を作るか

会話ごとに、いまどの工程にいるかと、PR がどの段階にあるかを決める機能である。完了と PR より前の工程は会話の AI が知らせ、PR と merge 済みはアプリが GitHub の PR を見て決める。完了は、AI が依頼された作業全体のゴールを達成したと確かめたときだけ知らせる。

**使う人**: 開発者。一覧のカードと会話の画面で、工程と PR の段階を読む。工程を知らせるのは会話の AI で、PR を見るのはアプリである

**流れ**:

1. 開発者が設計や実装を頼む。設計を完了すると、実装は別の会話で進む。設計だけの依頼なら実装は始まらない
2. AI は、工程が変わるたびにツールで知らせる。依頼された作業全体のゴールを達成したと確かめたら、完了を知らせる
3. AI は PR を作ると、その URL をツールで知らせる。アプリは、知らされた PR と会話のブランチの PR の状態を GitHub で確かめる
4. open の PR がある会話は PR の工程になる。会話の PR がすべて merge され、完了や設計完了の知らせが無く、merge より後に別の工程も知らせていなければ merge 済みになる。merge 済みは PR のカラムに残り、AI が完了を知らせると完了になる
5. 一覧のカードが工程のカラムへ移る。PR と merge 済みのカードは PR のカラムに残り、PR の段階を出す

**工程**:

| 工程 | 決めるもの | 意味 |
| --- | --- | --- |
| 応答 | AI (知らせが無いときも) | 質問への回答や調査をしている |
| 設計 / 設計レビュー | AI | 設計書を書いているか、設計をレビューしている |
| 実装 / 実装レビュー | AI | コードやテストを変えているか、変更をレビューしている |
| 完了 | AI | 依頼された作業全体のゴールを達成したことを確かめた |
| PR | アプリ | open の PR がある |
| 設計完了 | アプリ | 承認した設計の完了を受け付けた |
| merge 済み | アプリ | 会話の PR がすべて merge された (まだ完了ではない) |

**主な決まり**:

- 工程は決まった順に進まなくてよい。AI が知らせた工程へそのまま移り、前の工程へ戻ることもある
- 会話に open の PR が 1 件でもあれば、AI の知らせより PR の工程を優先する
- merge されずに閉じた PR は数えない
- PR がすべて merge されても、AI が完了を知らせるまでは完了にしない
- 完了は、AI が依頼された作業全体のゴールを達成したと確かめて知らせたときだけにする。1 件の PR の merge だけでは知らせない
- アプリは工程を見て AI を始めることも止めることもしない。工程は表示と記録のためだけに使う
- 工程が変わるたびに時刻を付けて記録し、あとから工程ごとの時間を数えられるようにする

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| AI が知らせる工程の記録 (`report_conversation_stage`、`complete_design`、開き直し) | 契約 | 状態機械: どの工程からどの工程へも知らせだけで移り、移れない組が無い。開き直しは工程を空にするだけで、移る先は応答の 1 つである |
| AI が知らせる PR の記録 (`report_pull_request`) | 契約 | 状態機械: 結びつけを足すだけで、外す操作が無い |
| PR の確認 (取得の契機、gh の呼び出し、保存) | シーケンス | 状態機械: PR の状態は GitHub が持ち、アプリは取得した値を写すだけである。取得は契機によらず同じ手順をたどる |
| PR の段階と、会話の工程の決め方 | デシジョンテーブル | 状態機械: AI が知らせた工程と PR の集合から毎回決まり、自分では状態を持たない |
| 工程の移り変わりの記録 | 不変条件 | シーケンス: 書く順は会話の工程を書くトランザクションに従うだけで、守るのは「求めた工程が変わったときだけ 1 行足す」ことである |

## 入出力と振る舞い

### この機能の前提

- 本書は、会話の工程と PR の段階の正本である。一覧のカラムとカードの文 (`features/inbox.md`)、作業中の表示の工程 (`features/work-monitor.md`「作業の状況の求め方」) は、本書で求めた値を使う
- 対象は開発者が始めた会話 (`kind` が `chat`) である。スレッドは元の会話の行に畳むので、工程を持たない。スレッドには本書のツールを渡さない
- 一覧のセクション (判断待ち・指示待ち・作業中) と、PR の段階で要対応に出すかの決め方は `features/inbox.md`「一覧のセクション分け」が持つ
- GitHub の読み取りは、プロジェクトのディレクトリで `gh` を実行して行う。`gh` が無いときと認証が切れたときは、下の「PR を読む」の読めないときと同じに扱う
- 表とその列の定義は DESIGN.md「データスキーマ」が正本である

### AI が知らせる工程

会話の AI は、アプリのツール `report_conversation_stage` で工程を知らせる。知らせる値は `reply` / `design` / `design_review` / `implement` / `impl_review` / `done` とする。
設計の AI が `complete_design` で知らせた完了をランナーが受け付けると、元の会話に設計完了 (`design_completed`) を書く。実装先を作るときには、その会話にも最初の工程として実装を記録する。設計完了はアプリが確定する値で、以下の報告ツールには渡せない (`features/design-implementation.md`「作成と配達の順」)。

決定: PR より前の工程と完了は AI がツールで知らせる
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
| `done` | 完了 | 完了 | 依頼された作業全体のゴールを達成したことを確かめた |

- 空と `reply` は、どちらも応答として扱う。比べるときは空を `reply` と読み替える
- `done` は、依頼全体のゴールを達成したと AI が確かめたときに知らせる。1 件の PR が merge されただけや、作業の途中では知らせない。質問への回答だけの会話では知らせない。設計の完了は `complete_design` で知らせ、`done` は使わない
- `done` のあとに同じ会話で別の作業を頼まれたら、AI はその作業の工程 (`design` や `implement` など) を知らせる。AI が完了の判断を間違えたときや、呼び忘れたときは、開発者が会話で指示して `done` を知らせさせる
- `report_conversation_stage` と `report_pull_request` は、どちらも開発者に許可を確かめずに実行する (`features/conversation.md`「AI に渡すツール」)
- `report_conversation_stage` と `report_pull_request` は、開発者が始めた会話 (`chat`) にだけ渡す。ツールの登録で会話の種類を `chat` に限る (`features/conversation.md`「会話の種類ごとに渡すツール」)
- ツールの入力は `stage` (上の表の空以外の値) だけである。表に無い値は、ツールの失敗「工程は reply・design・design_review・implement・impl_review・done のどれかを指定してください」を返し、何も書かない
- ランナーは、受けた工程が保存してある工程 (`conversations.stage`) と同じで、会話の `closed_at` が空で、`stage_changed_at` より後に merge された PR が無ければ、何も書かずに「記録しました」を返す。同じ知らせで工程の経過を数え直さないためである。merge の後に同じ工程を知らせ直したときは時刻を書き直すので、会話の工程は merge 済みから知らせた工程に戻る (下の「会話の工程の決め方」)
- 工程が違うか `closed_at` が入っていれば、`conversations.stage` と `conversations.stage_changed_at` (受けた時刻) を書き、「記録しました」を返す。同じトランザクションで下の「工程の移り変わりの記録」を行う。続けて、知らせ `conversation_parts` (`stage`) を出す (`features/runtime.md`「ランナーからの知らせ」)
- 画面のサーバーは、この知らせを受けると `inbox` の `changed` と、`conversation:<id>` の `changed` (`parts` に `stage`) を出す
- 保存した工程は、別の工程の報告か設計の完了まで保つ。番が始まっても終わっても、AI が止まっても変えない (BR-120)
- 閉じても設計完了を含めて保存した工程は消さない。閉じた会話の工程の移り変わりを記録として残すためである。PR は閉じた後も読むので、閉じた後に merge された会話は、カードの段階の行が `merge 済み` に変わる
- 開き直すとき、画面のサーバーは `closed_at` を空にするのと同じトランザクションで、`stage_changed_at` が空か `closed_at` 以前なら `stage` と `stage_changed_at` を空にする。開き直す経路のすべてで同じにする (`features/conversation-lifecycle.md`「開き直す (再開)」)。結びついた PR は外さない
- ランナーが送信を受け付けてから画面のサーバーが開き直すまでに AI が知らせた工程は、`closed_at` より後の時刻で書かれるので消さない
- 工程を空にしたときは、画面のサーバーが `inbox` の `changed` と `conversation:<id>` の `changed` (`parts` に `stage`) を出す

決定: 閉じた会話を開き直すと、AI が知らせた工程を応答に戻す
理由: 閉じた時点で作業は一区切りついている。開き直すのは、多くが続きの相談のためである。実装の続きを頼めば、AI が実装を知らせ直す。PR は GitHub の状態なので、開き直しでは変えない
採らなかった案: 閉じたときの工程を保つ (相談のつもりで開き直した会話が、実装のカラムに戻る)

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
| 60 秒ごと | 状態が open の PR と、まだ一度も読めていない PR (`state` が空) のすべて。会話が閉じていても読む |
| ランナーが起動した | 60 秒ごとと同じ |

- 同じ PR の取得が動いているあいだに次の契機が来たら、重ねて動かさず、その取得の結果を使う
- 解除したプロジェクト (`projects.removed_at` がある) の会話の PR は読まない
- merge 済みと、merge されずに閉じた PR は、一度読めたらもう読まない。GitHub に PR が無いと返された PR も、以後は読まない

PR を読む:

```bash
gh pr view <url> --json url,number,state,isDraft,reviewDecision,reviewRequests,mergedAt,headRefOid,statusCheckRollup
```

- 作業ディレクトリはプロジェクトのディレクトリとする
- 読めたら、`state` (`OPEN` / `MERGED` / `CLOSED` を小文字で)・`is_draft`・`review_decision` (空なら空)・`review_requested` (`reviewRequests` が 1 件以上なら真。Code Owner の自動の依頼 (`asCodeOwner` が真) も含む)・`checks` (下の表)・`merged_at`・`head_commit` (`headRefOid`)・`number`・`fetched_at` を書き、`fetch_error` を空にする
- 読めなければ、前に読めた値を残し、`fetch_error` に `gh` の標準エラーの 1 行目を書く。次の契機で読み直す
- GitHub が PR が無いと返したら (標準エラーが `Could not resolve to a PullRequest` を含む)、`state` を `not_found` にして数えなくし、以後は読まない。誤った URL を知らせた会話が、PR の工程に残り続けないためである。`not_found` は、merge されずに閉じた `closed` とは分ける。閉じた PR を AI が知らせ直したときは読み直すが、存在しない PR は読み直さないためである
- PR の行を足したとき、または PR の値か `fetch_error` を書いたあとに求め直した会話の工程か、いちばん遠い PR の段階 (下の「PR の段階」) が変わったときは、知らせ `conversation_parts` (`pull_requests`) を出す。画面のサーバーは `inbox` の `changed` と、`conversation:<id>` の `changed` (`parts` に `stage`) を出す。開いている会話の作業中の表示の工程も読み直させるためである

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
| `checks` が `failed` | CI の失敗 | `CI の失敗` | 2 |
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

会話の工程は、保存した工程 (AI の報告または設計完了) と、数える PR (`state` が `closed` でも `not_found` でもない PR) から、次の表で求める。表は上の行から順に当てはめる。

| 数える PR | 保存した工程 | 会話の工程 |
| --- | --- | --- |
| merge 済みでない PR が 1 件以上ある | 問わない | PR |
| 1 件以上あり、すべて merge 済み | `done` か `design_completed` | 保存した工程 |
| 1 件以上あり、すべて merge 済み | `stage_changed_at` が、いちばん新しい `merged_at` より後 | 保存した工程 |
| 1 件以上あり、すべて merge 済み | 上に当たらない | merge 済み |
| 無い | 問わない | 保存した工程 (空なら応答) |

| 会話の工程 | 工程の分類 |
| --- | --- |
| 応答 | 応答 |
| 設計・設計レビュー | 設計 |
| 実装・実装レビュー | 実装 |
| PR・merge 済み | PR |
| 設計完了・完了 | 完了 |

- 工程の分類は、一覧のカラムの決まり (`features/inbox.md`「ボードのカラム」) に使う
- 工程の経過の始まりは、会話の工程が PR か merge 済みなら、その工程に移った「工程の移り変わりの記録」の時刻とする。ほかは `stage_changed_at` とする (`features/work-monitor.md`「作業の状況の求め方」)

決定: open の PR がある会話は、AI の知らせによらず PR の工程にする
理由: PR を作った後の作業は、多くがレビューの指摘や CI の失敗を直すことで、PR を merge するための作業である。AI が実装を知らせ直すたびにカードが実装のカラムへ戻ると、PR が残っていることが一覧から見えなくなる
採らなかった案: AI が知らせた工程を優先する (PR を直すたびに、PR のカラムと実装のカラムを行き来する)

決定: PR がすべて merge されても、AI が完了を知らせるまでは完了にしない
理由: 1 回の会話で複数の issue や作業を進めることがあり、PR が merge されただけでは依頼全体が終わったか分からない。merge 済みのあいだは PR のカラムに残し、AI が番を終えていれば完了を忘れているので要対応に出す (`features/inbox.md`「一覧のセクション分け」)
採らなかった案: PR がすべて merge されたら完了にする (複数 issue の途中で完了のカラムへ移り、次の作業が完了のカラムに隠れる)。merge のあとに AI が工程を知らせ直すまで完了にしない (AI は工程が変わっていないので知らせ直さない)。アプリが merge 後の既定ブランチの CI を待つ (既定ブランチの CI を見張る仕組みを新しく作る必要があり、複数の issue のどれで完了にするかも決まらない)

決定: PR がすべて merge された後に AI が工程を知らせたら、その工程にする
理由: 同じ会話で次の作業を頼むことがある。merge 済みのまま残すと、次の作業の設計や実装が PR のカラムに隠れる

決定: 保存した工程が `done` か `design_completed` なら、PR の merge より前の知らせでも、すべての PR が merge された後にその工程にする
理由: 完了や設計完了を知らせたあとに PR が merge されても、完了したことを取り消さない。PR が open のあいだに完了や設計完了を知らせた場合は、open の PR を優先する

### 工程の移り変わりの記録

会話の工程 (上の「会話の工程の決め方」で求めた値) が変わるたびに、`conversation_stage_events` に 1 行足す。

- 足すのは、AI の工程の知らせや設計完了を書いたとき、PR の行を足したとき、PR の確認で PR の値か `fetch_error` を書いたときである。書いた後に会話の工程を求め直し、最後に記録した工程と違えば、同じトランザクションで 1 行足す。記録がまだ無い会話では、応答と比べる
- `seq` は、同じトランザクションの中で、その会話の行の最大値 + 1 (行が無ければ 1) とする
- きっかけは、AI の工程の知らせと設計完了の確定が `report`、PR の行の追加と PR の確認が `pull_request`、開き直しが `reopen` である
- 行は、会話の ID・求めた工程 (`reply` / `design` / `design_review` / `implement` / `impl_review` / `done` / `design_completed` / `pr` / `merged`)・時刻・きっかけ (`report` / `pull_request` / `reopen`) を持つ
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
- 設計や実装をやめて、質問への回答や調査だけに戻ったら reply
- 依頼された作業全体のゴールを達成したことを確かめたら done を知らせてください。複数の issue などを頼まれたときは、すべてが終わってから知らせてください。1 件の PR が merge されただけや、作業の途中では知らせないでください。質問への回答だけの会話では done を知らせないでください。設計の完了は mcp__mantra__complete_design で知らせてください。
- 工程が変わらないあいだは、知らせ直さないでください。作業の途中で寄り道の質問に答えるときも、工程は変えないでください。
PR を作ったら、そのたびに URL を mcp__mantra__report_pull_request で知らせてください。PR からあとの工程は、アプリが GitHub で確かめます。PR がすべて merge されても、done を知らせるまでは PR のカラムに merge 済みで残ります。
PR の URL が間違っていたら、その PR はアプリが数えません。開発者が正しい PR の URL を伝えて知らせてと言ったときは、mcp__mantra__report_pull_request で知らせてください。
```

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 工程の値と分類、会話の工程の決め方 | ドメイン | `src/shared/activity/stage.ts` | 足す |
| PR の段階の決め方と、検査の行から `checks` を決めること | ドメイン | `src/shared/pull-request/pr-stage.ts` | 作る |
| `report_conversation_stage` の値の検査と記録 → conversations, conversation_stage_events | アダプター (MCP) | `src/runner/modules/conversation/adapter/stage-tool.ts` | 足す |
| 追加の指示の文 | ドメイン | `src/runner/modules/conversation/domain/stage-instructions.ts` | 足す |
| `report_pull_request` の URL の検査と結びつけ → conversation_pull_requests | アダプター (MCP) | `src/runner/modules/pull-request/adapter/pull-request-tool.ts` | 作る |
| `gh pr view` と `gh pr list --head` の実行と応答の読み取り | アダプター | `src/runner/modules/pull-request/adapter/gh-pull-requests.ts` | 作る |
| 取得の契機、重ねない制御、保存、工程の求め直し、知らせ → conversation_pull_requests, conversation_stage_events | ユースケース | `src/runner/modules/pull-request/usecase/watch-pull-requests.ts` | 作る |
| 表の読み書き → conversation_pull_requests, conversation_stage_events | アダプター (Repository) | `src/runner/modules/pull-request/adapter/sqlite-pull-request-store.ts` | 作る |
| 番の終わりと起動と 60 秒ごとの契機、ツールの登録の配線 | 配線 | `src/runner/app.ts` | 足す |
| 開き直しで工程を空にするときの記録 → conversations, conversation_stage_events | アダプター (Repository) | `src/server/modules/conversation/adapter/repository.ts` | 足す |
| 表の定義と移行 | インフラ | `src/shared/db/schema.ts` | 足す |

## エッジケースの決定

1. **空・最小データ**: PR も工程の知らせも無い会話の工程は応答である。PR が 1 件だけで一度も読めていなければ、工程は PR で、段階は確認中 (取得に失敗していれば読めない) である。`done` だけを知らせた PR の無い会話は完了である
2. **上限・境界値**: 1 つの会話に結びつく PR の数に上限は設けない。`gh pr list --head` は 5 件までを読む。同じブランチに 6 件以上の PR が作られることは無いと見なす。`merged_at` と `stage_changed_at` が同じ時刻なら、`stage_changed_at` が merge より後に当たらない。完了か設計完了の知らせが無ければ merge 済みにする (「より後」に当たらない)
3. **エラー時に利用者へ見えるもの**: `gh` が失敗したら前に読めた値を残す。一度も読めていない PR は、段階の文 `PR を読めません` で出る。失敗の理由の文は画面に出さない。`gh` の認証切れも同じに扱う
4. **並行操作・二重実行**: 同じ PR の取得は重ねない。AI の工程の知らせと PR の値の書き込みが同時に来ても、どちらも書いた後に工程を求め直すので、最後に書いた側の求め直しが最新の値になる。記録の行は、最後に記録した工程と違うときだけ足す。open の PR があるあいだに `done` を知らせても、PR の工程のままにする
5. **再表示時の整合**: 一覧と会話の画面は、`inbox` と `conversation:<id>` の `changed` を受けて読み直す。開いていなかった画面は、開いたときに最新の値を読む
6. **表示の寿命**: PR の段階の文は、次に読めた値で変わるまで残る。merge されずに閉じた PR と、GitHub に PR が無いと返された PR は、読めた時点で数えなくなる。`done` は、次に別の工程を知らせるか、会話を閉じて開き直すまで残る
7. **送る前のデータ**: 該当なし (開発者が入力するものが無い)
8. **状態の移り変わり**: 会話の工程は「会話の工程の決め方」の表で毎回求め、移れない組は無い。`done` のあとに別の工程を知らせると、その工程へ移る。open の PR があるあいだは、`done` を知らせていても PR の工程のままである。開き直しは `done` を含む保存した工程を空にし、PR は外さない
9. **自動で進むこと**: アプリは 60 秒ごとと起動時に PR を読み直す。読んだ結果で AI を始めたり止めたりはしない。PR がすべて merge されても、アプリは完了にしない。完了は AI が `done` を知らせたときにだけ進む
10. **端末と画面をまたぐこと**: 工程と PR の値はサーバーに 1 つだけ持ち、どの端末も同じ値を読む
11. **並びと数え方**: 会話に PR が複数あるときは、段階の順がいちばん小さい PR を代表にし、同じ順なら番号の小さい PR を選ぶ。工程の経過は「会話の工程の決め方」の始まりから数える。完了の時刻は、閉じていない会話では `done` と `design_completed` は `stage_changed_at`、閉じた会話では `closed_at` とする
12. **既存への波及**:
    - `conversations.stage` の既存の値は、DESIGN.md「会話の工程と PR の表を足す移行」で移行する。`review` は `impl_review` に、`pr`・`ci`・`merge` は `implement` に書き換える。PR の工程は、移行のあとの最初の起動で、閉じていない会話のブランチの PR を探して求め直す (「PR の確認」の「ブランチの PR を探す」)。閉じた会話は、AI が知らせ直すまで実装のまま残る
    - 閉じていない会話で、PR がすべて merge 済みのものは、保存した工程が設計完了か、最後の merge より後に工程を知らせた会話を除き、この変更のあと `merge 済み` になる。完了のカラムから PR のカラム (AI が作業を終えていれば要対応の指示待ち) へ移る。最後の merge より後に知らせた工程があれば、その工程のカラムのままになる
    - 移った会話のデータは移行せず、開発者が会話で `done` を知らせるように指示する
    - `report_conversation_stage` の古い値 (`review`・`pr`・`ci`・`merge`) を知らせる AI は、ツールの失敗で新しい値を知る。`done` を知らない実行中の会話は、完了の知らせをしないまま `merge 済み` に残る
    - 工程の値で要素や文言を探しているテスト (`src/shared/activity/stage.test.ts`、`src/shared/activity/stage.prop.test.ts`、`src/shared/activity/conversation-stage.test.ts`、`src/runner/modules/conversation/adapter/stage-tool.test.ts`、`src/server/modules/conversation/adapter/stage-reopen.integration.test.ts`、`src/server/modules/conversation/adapter/design-links.integration.test.ts`、`src/runner/modules/pull-request/watch-pull-requests.integration.test.ts`、`src/server/modules/inbox/` の下のテスト) は、新しい値に合わせて直す。`design-links.integration.test.ts` は、設計完了のあとに PR が merge されても `design_completed` のままになる期待値に直す。E2E (`e2e/conversation-stage.spec.ts`) と UI スケッチ (`docs/design/UI_SKETCH.html`) も、完了の知らせで完了のカラムへ移る流れに直す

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

- 結合は本物の SQLite と `gh` の偽物で確かめる。60 秒ごとの契機は時計を差し替えて進める
- E2E は、`gh` の偽物が返す PR を open から merged に替えただけでは完了のカラムへ移らず、AI が完了を知らせると完了のカラムへ移ることを確かめる

E2E 対象動線: （US-093）AI が依頼された作業のゴールを達成して完了を知らせると、会話の工程が完了になり、カードが完了のカラムへ移る
