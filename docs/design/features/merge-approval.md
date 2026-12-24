# マージ承認とローカルでのマージ

- 種別: 機能設計書
- 対象 UC: UC-011 (docs/design/USECASES.md)
- 読み手: マージ承認の工程と、ローカルの既定ブランチへのマージを実装し、検査する人

## 何を作るか

実装が終わった会話を「マージ承認」の工程に置く。開発者が会話で証跡 (画面のスクリーンショットと API の実行結果) を確かめて承認すると、アプリがその会話のブランチを手元の既定ブランチ (main) に squash merge する。origin があれば、その既定ブランチを push する。続けて、対象の issue を閉じて会話を完了にする。
マージのあいだは、いまの段階と経過を会話と一覧に出す。別の端末で開いても同じ表示になる。失敗したら理由を残し、もう一度マージできるようにする。
PR は作らない。マージがコンフリクトするか、origin の変更を取り込むとコンフリクトするときは、マージを中止し、実装の工程に戻す。

**使う人**: 実装の結果を確かめて、手元の main に取り込みたい開発者。

**流れ**:

1. 実装の会話の AI は、実装と検証が終わったら証跡を撮って会話に並べ、マージ承認の工程を知らせる。対象の issue があれば番号も渡す
2. 一覧のカードがマージ承認のカラムへ移る。開発者は会話を開いて証跡を確かめる
3. 承認するなら、会話の画面の「マージする」ボタンを押すか、マージのコマンドを実行する
4. アプリは会話のブランチを手元の既定ブランチへ squash merge し、origin があれば push して、issue を閉じ、会話の工程を完了にする。カードは完了のカラムへ移る。マージのあいだは、いまの段階と経過を会話と一覧に出す
5. コンフリクトしたら、マージを中止し、工程を実装に戻して、会話に main を取り込んで解くよう知らせる。AI は衝突を解き、既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき、またはテストを直したときだけレビューと検証をやり直し、必要なときだけ証跡を取り直して、もう一度マージ承認を知らせる
6. 承認しないなら、開発者は会話に指摘を書く。工程は実装に戻り、AI は直して証跡を取り直し、もう一度マージ承認を知らせる

**主な決まり**:

- PR は作らない。マージは手元の既定ブランチに行い、origin があればその既定ブランチを push する
- push が拒否されたら、origin の既定ブランチを取り込んでマージをやり直す。取り込むとコンフリクトするときは、マージを中止する。自動で直せないときだけ、失敗を返して開発者に知らせる
- 証跡は会話に残る。アプリは証跡を別に保存しない
- マージするのは、AI がマージ承認を知らせた時点の作業場所の先頭のコミットに限る。知らせた後にコミットが増えたか、未コミットの変更があるときはマージしない
- マージは 1 件ずつ直列に行う。既定ブランチを checkout している作業場所 (無ければ一時的な作業場所) で行う
- マージのあいだは、いまの段階 (既定ブランチへの反映・origin への push・issue を閉じる) と経過を会話と一覧に出す。マージ中のあいだは同じ会話のマージの操作をもう一度受け付けない。失敗したら理由を会話に残し、もう一度マージできるようにする。失敗の理由は、もう一度マージするか、マージ承認の知らせが変わるまで残す
- マージが済んだら、会話を作った元の会話に知らせる (オーケストレーションの会話を起こすため)

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| マージ承認の知らせ (`report_conversation_stage` の `merge_approval` と `conversation_merge_approvals`) | 契約 | 状態機械: 呼び出しごとに結果を返し、記録は上書きと削除の 2 つだけ。完了の知らせと同じく、未コミットの変更の検査を前段に置く |
| マージの操作 (`POST /api/conversations/:id/merge`) | シーケンス、不変条件 | 状態機械: 承認の記録、worktree の状態、既定ブランチの worktree を確かめ、Git の操作と記録を 1 つの手順で進める。途中のコンフリクトと失敗で戻す先が決まっている |
| コンフリクトしたときの戻し方 | デシジョンテーブル | 状態機械: 試した結果 (衝突なし・コンフリクト・失敗) で、工程と記録と会話への発言が決まる |
| 元の会話への知らせ | シーケンス | 状態機械: 会話の作成の対応 (`conversation_creations`) から親を引き、知らせるかの条件を当てて、1 件の発言を送るだけ |
| マージの進み具合と失敗 (`merging_started_at`・`merge_phase`・`merge_issue`・`merge_error` と画面の状態) | デシジョンテーブル | 状態機械: 状態は `merging_started_at`・`merged_at`・`merge_error` の 3 つの列から毎回決まり、自分では状態を持たない。移り変わりはマージの操作の手順と、承認の行を書き換える規則に従う |
| 工程の値とカードの欄 | なし | デシジョンテーブル: 工程の分類とカラムは `features/conversation-stage.md` と `features/inbox.md` の表に 1 行足すだけで、組み合わせで結果が変わらない |

## 入出力と振る舞い

### この機能の前提

- 会話の工程と工程の分類は `features/conversation-stage.md`、一覧のカードとカラムは `features/inbox.md` が正本である
- 会話の worktree とブランチの作成と片付けは `features/worktree-terminal.md` と `features/conversation-lifecycle.md` に従う
- マージは手元の既定ブランチに行う。既定ブランチの先端は `refs/heads/<既定ブランチ>` とする。origin があるときは、マージしたコミットを origin の既定ブランチへ push する。push が失敗したときだけ、origin の既定ブランチを fetch して確かめる
- Git と `gh` の実行はランナーが行う。画面のサーバーはランナーの口 (`POST /conversations/:id/merge`) に頼み、結果を返す
- 証跡は会話の発言 (画像と実行結果) に残る。アプリは別に保存しない

### マージ承認を知らせる

会話の AI は `report_conversation_stage` で `merge_approval` を知らせる。入力を `{ stage, issues? }` にし、`issues` は正の整数の配列で、重複を許さず、`stage` が `merge_approval` のときだけ指定できる。ほかの工程で `issues` を指定したら、ツールの失敗「issues は merge_approval を知らせるときだけ指定できます。」を返し、何も書かない。

`stage` が `merge_approval` のとき、ランナーは次を確かめる。

- 会話が worktree で作業している (`conversations.worktree_id` があり、その worktree の `removed_at` が空) こと。無ければツールの失敗「マージ承認を知らせるには、作業場所が worktree である必要があります。」を返す
- worktree に未コミットの変更が無いこと。`done` の検査と同じ数え方 (`features/conversation-stage.md`「完了の知らせの受け付け」) で数える。1 件以上あれば、ツールの失敗「作業場所に未コミットの変更が <件数> 件あるので、マージ承認を記録しませんでした (例: <パス>)。変更をコミットしてから、もう一度 merge_approval を知らせてください。」を返す
- `issues` の番号は正の整数で、重複が無いこと。形が違えばツールの失敗を返す
- 会話に数える PR (`state` が `closed` でも `not_found` でもない PR) が 1 件も無いこと。あればツールの失敗「PR がある会話ではマージ承認を使えません。PR を merge するか閉じてから、もう一度お知らせください。」を返す。PR を優先する工程の決め方 (`features/conversation-stage.md`「会話の工程の決め方」) と両立させるためである

通ったら、`conversation_merge_approvals` に 1 行書き、工程を `merge_approval` にする。工程と工程の履歴は、ほかの工程の知らせと同じく、工程が変わるとき (または手動の印が付いているとき、閉じた会話、merge の後に知らせたとき) だけ書く。

| 列 | 内容 |
| --- | --- |
| `conversation_id` | 会話の ID。主キー。`conversations.id` への外部キー (`ON DELETE CASCADE`) |
| `worktree_id` | 知らせた時点の会話の worktree の ID |
| `branch` | 知らせた時点の worktree のブランチ |
| `commit` | 知らせた時点の worktree の HEAD コミット |
| `issues` | 閉じる issue 番号の配列 (JSON)。省略されたら空配列 |
| `created_at` | 知らせを受けた時刻 |
| `merged_at` | マージが済んだ時刻。まだなら空 |
| `merge_commit` | 手元の既定ブランチに作った squash のコミット。まだなら空 |
| `merging_started_at` | マージの操作を始めた時刻。操作中でなければ空 |
| `merge_phase` | いまの段階 (`preparing`・`pushing`・`closing_issues`)。操作中でなければ空 |
| `merge_issue` | `closing_issues` のとき、いま閉じている issue の番号。ほかのときは空 |
| `merge_error` | 直前のマージに失敗したときの文。失敗していなければ空 |

- 同じ会話に行がすでにあれば上書きし、`merged_at`・`merge_commit`・`merging_started_at`・`merge_phase`・`merge_issue`・`merge_error` を空に戻す (コンフリクトや指摘のあとに知らせ直したとき)
- 同じ値の `merge_approval` を知らせ直したときも、承認の記録は上書きする。工程と工程の履歴は、上のとおり工程が変わるときだけ書く
- 工程がマージ承認から離れたら、`conversation_merge_approvals` の行を消す。離れる契機は AI の知らせ・開発者の入力・マージの操作・手動のステータス・開き直しで工程を空にしたとき (その工程がマージ承認だったとき) である。ただし `merged_at` がある行は残す (会話の worktree を消すときの判定に使う)
- 保存した工程が `merge_approval` の会話に開発者の入力が届いたら、ランナーは工程を `implement` に戻し、`stage_manual` を外し、工程の履歴を足し、行を消す。この規則は `features/conversation-stage.md`「完了かペンディングかマージ承認の会話への開発者の入力」に従う。開発者の入力の範囲は同じ節のとおりとし、アプリが送る発言 (`merge_conflict`・`child_merged`・`command_stopped`) は数えない
- マージ承認は `:status` の値に無い。AI の知らせかマージの操作でだけ移る

### マージを承認する

開発者がマージを実行すると、画面のサーバーはランナーの口に頼み、ランナーが次の順に進める。同じ会話へのマージの要求は会話の直列処理で 1 つずつ扱い、既定ブランチを進める部分はプロジェクトを単位にした排他で 1 件ずつ行う。マージの要求を受けたら、直列処理に並べる前に、承認の行の `merging_started_at` が入っていないか確かめる。入っていれば、開始せず 409「マージしています。終わるまで待ってください。」を返す (1 回目が失敗しても、待っていた 2 回目が自動で始まらないようにする)。手順 1 の確認が通ったら、手順 2 に進む前に進み具合を `preparing` で記録する。手順 7 の push の直前に `pushing`、手順 9 の各 issue の直前に `closing_issues` と番号を記録する。失敗したら進み具合を消して `merge_error` に失敗の文を書き、成功したら手順 9 (issue が無ければ手順 8) の後に進み具合を消す。詳しい決まりは下の「マージの進み具合と失敗の記録」に書く。

1. **会話と承認の確認**: 会話が `chat` で閉じておらず、プロジェクトが登録されたままで、保存した工程が `merge_approval` で、`stage_manual` が偽で、`conversation_merge_approvals` の行があり、`merging_started_at` が空であることを確かめる。
   数える PR が 0 件で、`run_state` が `idle` であることも確かめる。`merging_started_at` が入っていれば、失敗を書かずに下の「API」の 409 の文を返す。それ以外で満たさなければ、下の「API」の 409 の文を返す。会話がマージ承認の工程で承認の行があるときは、この確認に失敗したときも `merge_error` に失敗の文を書く
2. **作業場所の確認**: 承認の行の `worktree_id`・`branch`・`commit` が、会話の worktree の今の値と一致し、worktree に未コミットの変更が無いことを確かめる。満たさなければ、下の「API」の 409 の文を返す。未コミットの変更があれば件数も添える
3. **既定ブランチの作業場所**: `git worktree list --porcelain` から、既定ブランチ (`refs/heads/<既定ブランチ>`) を checkout している worktree を探す (プロジェクトのディレクトリを含む)。無ければ、OS の一時ディレクトリに既定ブランチを checkout する一時的な worktree を作る (`worktrees` の表には登録せず、一覧にも出さない)。見つけた worktree に未コミットの変更があるか、merge か rebase の途中なら、下の「API」の 409 の文を返す。一時的な worktree の作成に失敗したら、失敗を返す
4. **衝突の確認**: 承認の行の `merge_commit` が入っていれば手順 5 と 6 の再試行なので、5 を飛ばして 6 へ進む。入っていなければ、既定ブランチの先端と承認のコミットを `git merge-tree --write-tree` で試す (共有の `src/shared/workspace/isolated-merge-tree.ts` を使い、利用者の merge driver・属性・merge の設定を使わない。`DESIGN.md`「既知の制約」の `git merge-tree`)。衝突するなら、既定ブランチを変えずに下の「コンフリクトしたとき」へ進む
5. **コミットを作る**: マージのコミットのメッセージを `git log --reverse --no-merges --format=%B <既定ブランチの元の先端>..<承認のコミット>` で作り (merge のコミットのメッセージは含めない)、空なら会話の題名を使う。4 の tree と、既定ブランチの元の先端を親にして `git commit-tree <tree> -p <元の先端> -m <メッセージ>` でコミットを作り、その SHA を承認の行の `merge_commit` に書く。commit-tree が失敗したら失敗を返す
6. **既定ブランチを進める**: 既定ブランチの worktree の先端が元の先端のままであることを確かめ、`git reset --hard <merge_commit>` で進める。失敗したら `git reset --hard <元の先端>` で戻し、承認の行の `merge_commit` を空に戻して失敗を返す。再試行で `merge_commit` が入っているときは、既定ブランチの先端が `merge_commit` ならこの手順を飛ばし、`merge_commit` の親なら `git reset --hard` だけを行い、どちらでもなければ失敗を返す (手順 5 と 6 の間で止まったときの再試行を同じ結果に収束させる)
7. **origin へ push する**: `git remote` に `origin` が無ければ 8 へ進む。あれば、push の前に `merge_phase` を `pushing` にして、`git push origin <merge_commit>:refs/heads/<既定ブランチ>` で既定ブランチを push する。`--force` は付けない。
   - push が成功したら 8 へ進む
   - push が失敗したら、`git fetch origin <既定ブランチ>` で origin の先端を確かめる。取得できないときは、下の「push が失敗したとき」に従って失敗を返す
   - origin の先端が `merge_commit` と同じなら、push は済んでいるので 8 へ進む
   - origin の先端が直前の基準 (初回は元の先端、やり直しの後は直前の origin の先端) と同じか、その子孫でないときは、下の「push が失敗したとき」に従って失敗を返す
   - origin の先端が直前の基準の子孫なら、origin の先端を親にして 4 と 5 をやり直す。衝突すれば「コンフリクトしたとき」へ進む。衝突しなければ、手元の既定ブランチを新しいコミットまで進め、`merge_commit` を書き換えて、もう一度 push する。このやり直しは 2 回まで行う (push は最大 3 回)。2 回やり直しても push できないときは、下の「push が失敗したとき」に従って失敗を返す
8. **記録**: トランザクションで、承認の行の `merged_at` に時刻を書き、会話の工程を `done` にし (`stage_changed_at` を書いた時刻にし、`stage_manual` を外す)、工程の履歴を足す (きっかけは `merge`)。トランザクションの中で、承認の行と工程が手順 1 のままであることを確かめ直す。変わっていれば、push していなければ既定ブランチを元の先端に戻し (`merge_commit` を空に戻す)、手順 1 の 409 の文を返す。push が済んでいれば、既定ブランチを戻さない (承認の行が残っていれば `merge_commit` もそのままにする)。issue が無いときは、この後に進み具合を空にし、`merge` の知らせを出す。issue があるときは、手順 9 の issue を閉じるあいだも進み具合を表示する
9. **issue を閉じる**: `issues` の各番号を、プロジェクトのディレクトリで `gh issue close <番号>` で閉じる。各番号を閉じる直前に、`merge_phase` を `closing_issues`、`merge_issue` をその番号にする。閉じられた番号と閉じられなかった番号を分けて返す。閉じられなくても、マージは取り消さない。閉じ終わったら進み具合を空にし、`merge` の知らせを出す
10. **元の会話への知らせ**: 下の「元の会話への知らせ」を行う
11. **一時的な worktree の片付け**: 3 で一時的な worktree を作ったなら、成功・コンフリクト・失敗のどの経路でも、最後に消す

### マージの進み具合と失敗の記録

`conversation_merge_approvals` の `merging_started_at`・`merge_phase`・`merge_issue`・`merge_error` から、画面と API が読むマージの状態を求める。会話の詳細 (`GET /api/conversations/:id`) の `merge` と、一覧のカードの `merge` に同じ形で入れる。マージの状態は会話の工程とは別に持つ。

| 条件 | 状態 | 中身 |
| --- | --- | --- |
| `merging_started_at` がある | `merging` | `startedAt` (開始時刻)、`phase` (`preparing`・`pushing`・`closing_issues`)、`issue` (`closing_issues` のときの issue の番号か空) |
| 上に当たらず、`merged_at` が空で `merge_error` がある | `failed` | `error` (失敗の文) |
| 上に当たらない | 無し | `null` (マージの状態を出さない) |

- `merging_started_at` があるあいだは、`merged_at` が入っていても (手順 8 の後で issue を閉じているとき) `merging` とする。
- `merge_error` は、手順 1 の確認で失敗したとき、手順 2 以降で失敗したとき、起動時の後始末でマージが途中で止まっていたときに書く。承認の行が無いか、`merged_at` があるときは書かない。
- `merge_error` は、もう一度マージを始めるか、AI が `merge_approval` を知らせ直すか、承認の行が消えるまで残す。

段階と画面の文:

| `merge_phase` | 記録する場面 | 画面の文 |
| --- | --- | --- |
| `preparing` | 手順 1 の確認が通ったとき。手順 2 から 6 まで (作業場所と既定ブランチの確認、衝突の確認、コミットの作成、既定ブランチを進める) | `既定ブランチに反映しています` |
| `pushing` | 手順 7 で origin へ push する直前。origin の変更を取り込んでやり直す push も含む | `origin へ push しています` |
| `closing_issues` | 手順 9 で各 issue を閉じる直前 | `issue #<番号> を閉じています` |

- origin が無ければ `pushing` は出さない。閉じる issue が無ければ `closing_issues` は出さない。
- `closing_issues` は手順 8 の後になる。そのため、このあいだは会話の工程が完了になっているが、マージの操作はまだ終わっていないものとして扱う (一覧のカードはマージ承認のカラムに残る。`features/inbox.md`「ボードのカラム」)
- 経過は `merging_started_at` から今までの時間で、`features/work-monitor.md`「作業中の会話の表示」の番の経過と同じ書き方 (`12秒`、`1分5秒`) とする。画面はマージ中のあいだ 1 秒ごとに計算し直す。
- 段階か issue の番号が変わったときだけ `merge_phase` と `merge_issue` を書き換え、`merge` の知らせを出す。同じ値なら書かない。

記録の更新:

- 手順 1 の確認が通ったら、`merging_started_at` に今の時刻、`merge_phase` に `preparing` を書き、`merge_issue` と `merge_error` を空にして、`merge` の知らせを出す。
- 失敗したら、`merging_started_at`・`merge_phase`・`merge_issue` を空にし、承認の行があり `merged_at` が空なら `merge_error` に失敗の文を書いて、`merge` の知らせを出す。
- コンフリクトしたら、承認の行を消すので進み具合も消える。`merge` と `stage` の知らせを出す。
- 成功したら、issue があるときは手順 9 の後、無いときは手順 8 の後に、`merging_started_at`・`merge_phase`・`merge_issue`・`merge_error` を空にして、`merge` の知らせを出す。
- 承認の行を上書きするときは、進み具合と `merge_error` を空にし、`merge` の知らせを出す (同じ工程の知らせ直しでも出す)。
- 工程がマージ承認から離れて承認の行を消すときは、進み具合も `merge_error` も消える (`merged_at` がある行は残す。成功のときに進み具合を消している)。
- ランナーが起動したとき、`merging_started_at` が入った行を調べる。`merged_at` がある行は進み具合だけを空にする (マージは済んでいる)。無い行は進み具合を空にし、`merge_error` に「マージの途中でランナーが止まりました。もう一度マージしてください。」を書く。どちらも `merge` の知らせを出す。
- 進み具合を片付ける書き込みに失敗しても、マージの成否は変えない (ログに残す)。残った進み具合は、ランナーの再起動時の後始末で消す。

### コンフリクトしたとき

| 結果 | 既定ブランチ | 会話の工程 | 承認の行 | 会話への発言 |
| --- | --- | --- | --- | --- |
| コンフリクト | 変えない | `implement` に戻す (`stage_manual` を外し、きっかけ `merge` で履歴を足す) | 消す (進み具合も消える) | アプリからの発言 (origin `merge_conflict`) を送り、番を始める |
| push が拒否され、origin の先端と衝突 | origin の先端に進める | `implement` に戻す (同じ) | 消す (進み具合も消える) | 同じ発言 (origin `merge_conflict`) |

発言の本文:

```text
既定ブランチ <名前> へのマージでコンフリクトしたため、マージを中止しました。既定ブランチの変更を取り込み、コンフリクトを解いてください。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、レビューと検証をやり直してください。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書いてください。画面や応答が変わるなら証跡も取り直してから、もう一度マージ承認を知らせてください。
```

- 画面には「既定ブランチ <名前> とコンフリクトしたので、マージを中止しました。会話で解いてから、もう一度マージ承認を求めます。」と出す
- AI は手元の既定ブランチの変更を取り込み (`git merge <既定ブランチ>`)、コンフリクトを解く。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、レビューと検証をやり直す。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書く。レビューと検証を毎回やり直すと、マージまでの時間が余分にかかるためである
- 画面や応答が変わるなら証跡を取り直し、変わらないときはすでに会話にある証跡のままでよい。どちらの場合も、`merge_approval` を知らせ直す
- 承認前の取り込み (スキルの Step 3-3) で衝突したときも、同じ条件でレビューと検証をやり直し、省いたときは理由を開発者への報告に書く。スキルの Step 3-3 と Step 6 は `harness/skills/dev-feat-impl/SKILL.md` に書く
- コンフリクト以外の失敗 (1〜6 の失敗と、コンフリクト以外の push の失敗) では、工程を変えず、失敗の文を画面に出す。失敗の文は `merge_error` に残り、もう一度マージするか、承認の記録が変わるまで画面に出す。作業場所の状態が変わっている (2 の失敗) ときは、AI が証跡を取り直して知らせ直す

### push が失敗したとき

| 結果 | 既定ブランチ | 会話の工程 | 承認の行 | 応答 |
| --- | --- | --- | --- | --- |
| origin から取得できない・origin の先端が進んでいない・分かれている・2 回やり直しても push できない | 元に戻す (やり直しの前の基準まで。初回は元の先端、やり直しの後は直前の origin の先端) | 変えない (`merge_approval`) | `merge_commit` を空に戻し、進み具合を消して `merge_error` に失敗の文を書く | 500 `internal` |
| 取り込むとコンフリクトする | origin の先端に進める | `implement` に戻す | 消す (進み具合も消える) | 200 `conflict` (「コンフリクトしたとき」と同じ) |

- 自動で直せる失敗は、origin の先端が直前の基準の子孫で、取り込んでもコンフリクトしないときである。origin の先端を取り込んでマージをやり直し、もう一度 push する
- 自動で直せない失敗では、手元の既定ブランチを元に戻し、承認を残したまま失敗を返す。開発者は原因を直して、もう一度マージする
- origin の先端が `merge_commit` と同じときは、push は済んでいるものとして成功にする

### 元の会話への知らせ

マージが済んだら、`conversation_creations` の `target_id` がこの会話で `completed_at` がある行を探し、`source_id` の会話 (元の会話) に次の条件でアプリからの発言 (origin `child_merged`) を送る。

| 条件 | 扱い |
| --- | --- |
| 元の会話が無い、削除されている、別のプロジェクト | 知らせない |
| 元の会話が閉じている | 知らせない |
| 元の会話の工程が完了かペンディング | 知らせない |
| 元の会話の `run_state` が `working`、または `idle` で生きている裏のタスクがある | 番の終わりに届ける。届く前の指示に預け、`queued_instructions.origin` に `child_merged` を保存する。配達のときも `user_message` の origin は `child_merged` のままにし、開発者の入力として数えない |
| 元の会話の `run_state` が `waiting_answer`・`waiting_permission`・`stopped`・`failed`・`usage_limited`、または `idle` で判断待ちの質問がある | 知らせない (質問の待ちを崩さず、止まった会話を自動で再開しない) |
| 上に当たらない (`idle` で判断待ちの質問も無い) | その発言で番を始める |

本文:

```text
「<会話の題名>」の実装がマージされて完了しました。
issue #<番号> を閉じました。
```

issue を閉じた番号が無ければ 2 行目は省く。番号が複数なら `issue #12、#13 を閉じました。` と並べる。この発言は開発者の入力に数えず、元の会話の工程を変えない。`child_merged` と `merge_conflict` は `features/runtime.md`「会話の記録の種類」の `origin` に足す。

- `child_merged` は、開発者の届く前の指示とまとめて 1 通にしない。配達のとき、`child_merged` の行は別の `user_message` (origin `child_merged`) として届け、開発者の指示はそれまでどおり `queued` の 1 通にまとめる

### 画面 (PC とスマホ)

| 操作・出来事 | PC | スマホ |
| --- | --- | --- |
| マージ承認のカード (待機) | 記号は待ち (`○`)。2 行目に「マージ承認 <作業時間>」を出す。一覧とプロジェクトのボードのカードからはマージできない (会話の画面で承認する) | 一覧には出さない (会話の画面で承認する) |
| マージ承認の会話の画面 | 会話の中 (証跡のあと) に「マージする」ボタンを出す。押すか `:merge` を実行すると、確認のモーダル「「<題名>」を <既定ブランチ> にマージしますか?」を出し、`y` でマージする | 会話の中 (証跡のあと) に「マージする」ボタン (高さ 44px) を出す。押すと確認を挟まずにマージする (P6) |
| マージ中 | 会話の「マージする」の位置に、doing の色の回る印と「マージしています… (<経過>)」、その下に muted で段階の文を出す。一覧のカードはマージ承認のカラムに置き、記号を作業中 (回る印)、2 行目に「マージ中 <経過>」、3 行目に段階の文を出す。マージする操作は出さず、`:merge` を実行したらメッセージ「マージしています。終わるまで待ってください。」を出す | 会話の「マージする」ボタンの位置に枠を出し、doing の色の回る印と「マージしています… (<経過>)」、その下に muted で段階の文を出す。ボタンは出さない。一覧のマージ承認のセクションの行は、状況の欄に doing の太字で「マージ中」、続けて経過と段階の文を ` · ` でつないで出す (例: `マージ中 12秒 · origin へ push しています`) |
| マージに失敗した | 会話の「マージする」の位置に、wait の色で失敗の文を出し、その下にメニューの行「もう一度マージする」(主の操作) を出す。一覧のカードは 2 行目を「マージ承認 <作業時間>」のままにし、3 行目に wait の色で「マージに失敗しました」を出す。 | 会話のボタンの位置に枠を出し、wait の色で失敗の文と「もう一度マージする」ボタン (高さ 44px) を出す。一覧のマージ承認のセクションの行は、状況の欄を「マージ承認 <作業時間>」のままにし、その下の 12px の行に wait の色で「マージに失敗しました」を出す。フラッシュには失敗の文を出さない |
| マージが済んだ | 「<題名> を <既定ブランチ> にマージしました」と出す。issue を閉じられなかった番号があれば添える。進み具合と失敗の表示は消え、カードは完了のカラムへ移る | 同じ文を出し、一覧へ戻る |
| コンフリクトした | サーバーの `message` を出し、カードは実装のカラムへ移る | 同じ |

- マージ中の表示は、マージの状態が `merging` のあいだ出す (会話の工程が完了になっていても、マージの操作が終わるまで出す)。失敗の表示は、マージの状態が `failed` のあいだ出す
- マージするボタンは、会話が開いていて (`closed_at` が空)、会話の工程が `merge_approval` で、マージの状態が無いときだけ出す
- マージ承認の会話の操作は、会話が開いていてマージの状態に合うときだけ出す。閉じた会話では出さない
- 経過は 1 秒ごとに計算し直す。動きを減らす設定では、回る印を止める
- 読み上げ: マージ中の表示は、状態の変化 (段階と issue の番号) だけを `role="status"` で読み上げ、1 秒ごとに変わる経過は読み上げない (`aria-live="off"` にする)。失敗の表示は `role="alert"` として読み上げる。カードの記号の読み上げは、マージ中は「マージ中」にする
- 失敗のカードの補足の全文 (失敗の文) は、カードの説明 (`title`) と、会話を開いたときの表示で読めるようにする
- 失敗のあと「もう一度マージする」を押したときも、PC では確認のモーダルを出す (`:merge` と同じ)。スマホでは確認を挟まずにマージする (P6)
- マージの API が失敗したときは、会話と一覧を読み直す。読み直したマージの状態が `merging` なら (期限切れで応答だけが失敗したとき)、失敗の表示を出さずマージ中の表示を続ける。`failed` なら失敗の文を出す (会話の画面では状態の枠に出ているので、メッセージ行とフラッシュには出さない)。状態が無ければ、サーバーの `message` を今までどおり出す
- 確認のモーダルの `y` 以外のキーはマージをやめる
- `:merge` のコマンドの決まり: 対象は表示中の会話で、引数は取らない (引数があるときは「使い方: :merge」と出す)。マージの状態が `merging` のときは、工程の確認より先に「マージしています。終わるまで待ってください。」と出す。工程がマージ承認でないときは「この会話はマージ承認の工程ではありません。」と出す。会話の画面でだけ使える。一覧の操作は `features/inbox.md`「一覧の操作」に従う
- `:merge` は `features/buffer-ui.md`「コマンド」の表にも載せる

## API

共通の規約 (接続範囲、エラーの形) は DESIGN.md「横断規約」の「接続範囲」と「エラー応答」に従う。

### POST /api/conversations/:id/merge

マージ承認の会話のブランチを手元の既定ブランチに squash merge し、origin があれば push する。本文は無い。画面のサーバーが受け付け、ランナーの口 (`POST /conversations/:id/merge`) に頼む。

- 応答の期限は 60 秒とする (git と複数の `gh issue close` を含むため、共通の 10 秒の例外とする)。過ぎたら 503 `runner_unavailable`、「マージの応答がありませんでした。少し待ってから、一覧で結果を確かめてください。」。応答が期限を過ぎてもランナーのマージは続き、進み具合と結果は `merge` と工程で確かめられる
- 200 (マージした): `{ "result": "merged", "closedIssues": [12], "failedIssues": [] }`。`closedIssues` は閉じられた issue の番号、`failedIssues` は閉じられなかった番号である。issue が無ければどちらも空配列である
- 200 (コンフリクトした): `{ "result": "conflict", "message": "既定ブランチ <名前> とコンフリクトしたので、マージを中止しました。会話で解いてから、もう一度マージ承認を求めます。" }`。会話の工程は実装に戻っている
- 失敗:
  - 会話が無い: 404 `not_found`、「会話が見つかりません。」
  - 409 `conflict`: 次のそれぞれの文を `message` に返す
    - 会話が `chat` でない: 「開発者が始めた会話だけマージできます。」
    - 閉じている: 「閉じた会話はマージできません。開き直してから操作してください。」
    - プロジェクトの登録が解除されている: 「プロジェクトの登録が解除されているのでマージできません。」
    - 工程が `merge_approval` でない: 「この会話はマージ承認の工程ではありません。」
    - マージ中 (`merging_started_at` がある): 「マージしています。終わるまで待ってください。」
    - 承認の記録が無い: 「マージ承認の記録がありません。AI にマージ承認を知らせてもらってください。」
    - 数える PR がある: 「PR がある会話ではマージできません。PR を merge するか閉じてから、もう一度押してください。」
    - `run_state` が `idle` でない: 「会話が作業中か止まっているのでマージできません。作業を終えるか再開してから、もう一度押してください。」
    - 作業場所の状態が変わっている: 「マージ承認したときと作業場所の状態が変わっています。証跡を取り直して、もう一度マージ承認を知らせてください。」(未コミットの変更があれば件数も添える)
    - 既定ブランチの worktree に未コミットの変更がある: 「既定ブランチ <名前> に未コミットの変更があるのでマージできません。片付けてから、もう一度押してください。」
    - 既定ブランチの worktree が merge か rebase の途中: 「既定ブランチ <名前> が merge か rebase の途中なのでマージできません。片付けてから、もう一度押してください。」
  - 500 `internal`: git か gh の失敗 (コンフリクトと `gh issue close` の失敗を除く)。`message` は「マージできませんでした。<理由>」とし、共通の「操作に失敗しました。もう一度操作してください。」の例外とする。origin へ push できないときは、手元の既定ブランチを戻し、承認を残す。理由の文には「既定ブランチ <名前> を origin へ push できませんでした。<git の理由>」か「既定ブランチ <名前> が origin と分かれているので push できませんでした。手元で状態を確認してください。」を使う。それ以外の git の失敗は、その理由を `<理由>` に入れる。`gh issue close` の失敗は失敗にせず、`failedIssues` に入れる

### マージの状態 (`merge`)

会話の詳細 (`GET /api/conversations/:id`) の応答に `merge` を足し、一覧 (`GET /api/inbox`) のカードにも同じ `merge` を入れる。形は次のとおりである。

```json
{ "state": "merging", "startedAt": 1764140000000, "phase": "pushing", "issue": null }
```

```json
{ "state": "failed", "error": "マージできませんでした。既定ブランチ main を origin へ push できませんでした。" }
```

- どちらでもないときは `null` とする
- 求め方と段階の文は「マージの進み具合と失敗の記録」に従う。`state` が `merging` のときは `startedAt`・`phase`・`issue` を持ち (`issue` は `phase` が `closing_issues` のときだけ番号)、`failed` のときは `error` を持つ
- `POST /api/conversations/:id/merge` の応答の形と文は変えない。失敗したときは、承認の行があり `merged_at` が空なら `merge_error` に同じ `message` を書く

### 会話の工程を知らせるツール (`report_conversation_stage` の変更)

- 入力を `{ stage, issues? }` にし、`issues` は正の整数の配列 (重複不可) とする。`merge_approval` のときだけ指定でき、指定した番号は `conversation_merge_approvals.issues` に保存する
- 説明文の工程の一覧に `merge_approval` を足し、`merge_approval` を知らせるときは実装と検証が終わった証跡を会話に並べてから知らせること、issue の番号を `issues` に渡すことを書く
- `done` の説明と検査は変えない。マージ承認の後は、AI が `done` を知らせる必要はない (アプリが `done` にする)

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 工程の値 `merge_approval`、分類 `merge`、きっかけ `merge`、工程の決め方 | ドメイン | `src/shared/activity/stage.ts` | 足す |
| マージ承認の記録の表 (`conversation_merge_approvals`) と `conversation_stage_events` の値の定義。進み具合と失敗の列 (`merging_started_at`・`merge_phase`・`merge_issue`・`merge_error`) を足す | インフラ | `src/shared/db/schema.ts` | 足す |
| マージ承認の記録の表と `queued_instructions.origin` の列を足す移行 | インフラ | `src/shared/db/migrations/0044_merge_approvals.sql` | 作る |
| マージの進み具合と失敗の列 (`merging_started_at`・`merge_phase`・`merge_issue`・`merge_error`) を足す移行 | インフラ | `src/shared/db/migrations/0049_merge_progress.sql` | 作る |
| マージの状態のスキーマ・段階の値・段階の文 (`mergePhaseText` など) と、列の値からマージの状態を求める関数 | 共有 | `src/shared/conversation/merge-status.ts` | 作る |
| `report_conversation_stage` の `issues` の検査、マージ承認の検査と記録、工程が離れたときの行の削除、承認の行を上書きしたときの `merge` の知らせ | アダプター (MCP) | `src/runner/modules/conversation/adapter/stage-tool.ts` | 足す |
| マージ承認の記録と進み具合の読み書き (始める・段階と issue を書き換える・失敗を書く・片付ける・起動時の後始末) → conversation_merge_approvals | アダプター (Repository) | `src/runner/modules/conversation/adapter/merge-approval-store.ts` | 作る |
| マージ承認の記録と進み具合の Port (`MergeApprovalStore` に始める・段階を書く・失敗を書く・片付ける・起動時の後始末のメソッドを足す) | ドメイン | `src/runner/modules/conversation/domain/merge-approval.ts` | 足す |
| マージの手順 (承認の確認、worktree の確認、衝突の確認、commit-tree、既定ブランチを進める、origin への push とやり直し、記録、issue の close、親への知らせ) と、進み具合と失敗の記録・`merge` の知らせ・起動時の後始末 | ユースケース | `src/runner/modules/conversation/usecase/merge-approval.ts` | 作る |
| 既定ブランチの worktree を探す・作る・消す、`git merge-tree` (共有の `src/shared/workspace/isolated-merge-tree.ts` を使う)、`git commit-tree`、`git reset`、未コミットの変更の数え方、origin の確認、`git push`、`git fetch`、系譜の確認 (`git merge-base --is-ancestor`) | アダプター | `src/runner/modules/conversation/adapter/merge-git.ts` | 作る |
| `gh issue close` の実行と結果の読み取り。各番号を閉じる前に、その番号を知らせる | アダプター | `src/runner/modules/pull-request/adapter/gh-issues.ts` | 作る |
| 元の会話への発言 (`child_merged`) と、コンフリクトの会話への発言 (`merge_conflict`) を送る。`conversation_parts` の `merge` を出す | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` (マージの手順から呼ぶ)、`src/shared/ipc.ts` | 足す |
| 届く前の指示に `origin` を保つ (`queued_instructions.origin`)。`0044_merge_approvals.sql` で列を足す | インフラ、ユースケース | `src/shared/db/schema.ts`、`src/shared/db/migrations/0044_merge_approvals.sql`、`src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| ランナーの口 `POST /conversations/:id/merge` と、ツール・ユースケースの組み立て、直列処理に並べる前のマージ中の確認 | 配線 | `src/runner/app.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/shared/ipc.ts` | 足す |
| 起動時に、進み具合が残った承認の行を後始末する | 配線 | `src/runner/app.ts` | 足す |
| 会話の詳細の応答にマージの状態 (`merge`) を入れる | API ハンドラ | `src/server/modules/conversation/adapter/http.ts`、`src/server/modules/conversation/adapter/repository.ts`、`src/server/modules/conversation/domain/ports.ts`、`src/shared/conversation/api.ts` | 足す |
| 画面のサーバーの口 `POST /api/conversations/:id/merge` と、ランナーへの転送 | API ハンドラ | `src/server/modules/conversation/adapter/http.ts` | 足す |
| マージの API のルート | API ハンドラ | `src/server/modules/conversation/adapter/merge-routes.ts` | 作る |
| 開発者の入力で `merge_approval` を `implement` に戻し、承認の行を消す | ユースケース | `src/runner/modules/pull-request/usecase/watch-pull-requests.ts` | 足す |
| 工程がマージ承認から離れたときの行の削除 (AI の知らせ・マージの操作) | ユースケース | `src/runner/modules/pull-request/usecase/watch-pull-requests.ts` | 足す |
| 手動のステータスを変えてマージ承認から離れたときの行の削除 | ユースケース | `src/server/modules/conversation/usecase/set-status.ts` | 足す |
| カードのカラムと記号、マージ承認のカードの文 | ドメイン | `src/server/modules/inbox/domain/board.ts`、`src/shared/inbox/schema.ts` | 足す |
| 会話の中の「マージする」ボタン | UI | `src/front/components/conversation/merge-approval-button.tsx` | 作る |
| PC の確認のモーダルとマージの API の呼び出し | UI | `src/front/lib/conversation/session.ts`、`src/front/lib/conversation/merge-approval.ts` | 足す |
| PC の会話の末尾のマージ中の表示 (回る印・経過・段階の文)、失敗の文と「もう一度マージする」の行、マージ中の操作を断る処理、マージの API の失敗の扱い | UI | `src/front/lib/conversation/session.ts`、`src/front/lib/conversation/work-monitor.tsx`、`src/front/lib/conversation/merge-approval.ts` | 足す |
| 一覧のカードのマージ中の状況の欄 (「マージ中 <経過>」) と補足 (段階の文)、失敗の補足 (「マージに失敗しました」)、記号の読み上げ (「マージ中」)、1 秒ごとの経過 | UI | `src/front/components/board/inbox-board.tsx` | 足す |
| `:merge` コマンドの登録と引数の検査、マージ中のときのメッセージ | UI | `src/front/lib/conversation/merge-command.ts`、`src/front/lib/conversation/session.ts` | 足す |
| 会話の状態と一覧のカードのスキーマに `merge` を足し、画面の型に合わせる | UI (共有) | `src/shared/conversation/api.ts`、`src/front/lib/conversation/types.ts` | 足す |
| スマホの会話の画面の「マージする」ボタンとマージの API の呼び出し、マージ中の枠 (回る印・経過・段階の文)、失敗の枠 (失敗の文と「もう一度マージする」)、一覧のマージ承認の行のマージ中と失敗の表示 | UI | `src/front/phone/screens/ConversationScreen.tsx`、`src/front/phone/screens/ListScreens.tsx` | 足す |
| 追加の指示の文 (`merge_approval` と `issues` の知らせ方) | ドメイン | `src/runner/modules/conversation/domain/stage-instructions.ts` | 足す |
| `conversation_stage_events` のきっかけ `merge`、`origin` の `merge_conflict` と `child_merged` | 共有 | `src/shared/activity/stage.ts`、`src/shared/events.ts` | 足す |
| コンフリクトしたときの AI の手順 (Step 3-3 と Step 6) | ハーネス | `harness/skills/dev-feat-impl/SKILL.md` | 足す |
| マージの状態の求め方と段階の文の単体テスト | テスト | `src/shared/conversation/merge-status.test.ts` | 作る |
| 進み具合・失敗・起動時の後始末の結合テスト | テスト | `src/runner/modules/conversation/adapter/merge-approval.integration.test.ts` | 足す |
| マージ中のカード、会話の末尾、スマホの会話と一覧の行、マージ中の操作の単体テスト | テスト | `src/front/components/board/inbox-board.test.ts`、`src/front/lib/conversation/session.test.ts`、`src/front/phone/screens/ConversationScreen.test.tsx`、`src/front/phone/screens/ListScreens.test.tsx` | 足す |

## エッジケースの決定

1. **空・最小データ**: issue を指定しないマージ承認でも、マージはできる (issue を閉じる処理だけを行わない)。`issues` が空配列のときも同じである。マージ承認の記録が無い会話はマージできない。origin が無く閉じる issue も無ければ、段階は `preparing` のあとすぐに進み具合が消える。マージの状態は、承認の行が無い会話と、進み具合も失敗も無い会話では `null` になる
2. **上限・境界値**: `issues` の件数に上限は設けない (重複は許さない)。マージのコミットメッセージが空になるときは会話の題名を使う。閉じる issue が複数あれば、1 件閉じるたびに `merge_issue` を書き換える。経過は 59 秒まで `<秒>秒`、60 秒から `1分<秒>秒` と書く (`features/work-monitor.md`「作業中の会話の表示」)
3. **エラー時に利用者へ見えるもの**: マージの失敗は、サーバーの `message` を画面に出す。失敗の文は承認の行の `merge_error` に残す (承認の行があり `merged_at` が空のとき)。会話の画面、一覧のカード、スマホの一覧の行への出し方は「画面 (PC とスマホ)」に従う。手順 6 の失敗と、手順 7 で push できない失敗 (コンフリクトを除く) では、既定ブランチを戻して `merge_commit` を空に戻す。戻す git の操作も失敗したときは、その理由を失敗の文に添える。issue を閉じられなかったときは、マージを完了したうえで、閉じられなかった番号を応答の `failedIssues` と完了のメッセージに出す。期限切れで応答だけが失敗したときと、ランナーが途中で止まったときの扱いは「マージの進み具合と失敗の記録」に従う
4. **並行操作・二重実行**: 同じ会話へのマージの要求は、会話の直列処理で 1 つずつ扱う。マージ中のあいだに届いた 2 回目の要求は、直列処理に並べる前に「マージしています。終わるまで待ってください。」で失敗する (1 回目が失敗しても自動で始まらない)。1 回目が成功した後に届いた要求は「この会話はマージ承認の工程ではありません。」で失敗する。別の会話のマージが同時に来ても、既定ブランチを進める部分をプロジェクトを単位にした排他で 1 件ずつにする。待っている間に既定ブランチの先端が変わったら、排他の中で手順 4 からやり直す。手順 5 と 6 の間、または 7 の push の途中で止まったときの再試行は、`merge_commit` と既定ブランチの先端で再開位置を決める (手順 6)。push が成功して記録の前に止まったときは、同じコミットをもう一度 push しても fast-forward で成功する。マージ中のあいだは画面のマージの操作を出さず、`:merge` を実行してもメッセージ「マージしています。終わるまで待ってください。」を出して開始しない。別の端末で開いた画面にも同じマージ中の表示が出る。マージの途中に開発者の入力か `:status` で工程が変わったときは、承認の行が消え、進み具合も表示も消える。マージの手順 8 の確かめ直しで失敗し、push していなければ既定ブランチを戻す (既存の規則)
5. **再表示時の整合**: マージの操作のあいだは、ランナーが `merge` の知らせを出し、画面のサーバーが `inbox` と `conversation:<id>` の `changed` を出す。画面はそれを受けて一覧と会話を読み直す。マージの後、画面は `inbox` と `conversation:<id>` の `changed` を受けて読み直す。会話の詳細と一覧は、つなぎ直したときと開き直したときに SQLite から最新の値を読む。5 秒ごとの一覧の読み直しでも追いつく
6. **表示の寿命**: マージ中の表示と失敗の表示を消す契機は「マージの進み具合と失敗の記録」に従う。マージ承認の承認の行は、工程がマージ承認から離れたら消す。マージが済んだ行は残す (会話の worktree を消すときの未 push の判定に使う)。マージ承認の会話の画面の操作は、工程がマージ承認のあいだだけ出す
7. **送る前のデータ**: マージ承認の知らせに、開発者の書きかけや届く前の指示は関係しない。承認の知らせを受けてからマージするまでのあいだに開発者の入力が記録されたら、`done` の知らせと同じく、承認を記録しない (控えた `seq` より後に開発者の入力があれば記録しない)。届く前の指示が預けられただけで記録に書かれていないときは承認を記録し、その指示が配達されたときに開発者の入力として実装へ戻す。進み具合と失敗の記録に、開発者の書きかけや届く前の指示は関係しない
8. **状態の移り変わり**: 工程は `merge_approval` から `done` (マージ) か `implement` (コンフリクト・開発者の入力) に移る。`merge_approval` のあいだに AI がほかの工程を知らせたら、その工程に移り、承認の行を消す。`:status` ではマージ承認を設定できないが、`:status` で別のステータスに変えるとマージ承認から離れて承認の行を消す (`merged_at` がある行は残す)。マージの状態は、承認の行が無いか `merging_started_at` も `merge_error` も無ければ無し、`merging_started_at` があれば `merging`、`merging_started_at` が空で `merged_at` が空で `merge_error` があれば `failed` である。`merging` は成功・コンフリクトで無しに、失敗で `failed` に移る。`failed` はもう一度マージすると `merging` に、承認の行が上書きか削除されると無しになる
9. **自動で進むこと**: マージは開発者の操作のときだけ行う。工程の変化や起動をきっかけにしない。コンフリクトのときに会話の AI を始めるのはマージの操作の一部として行う。マージが済んだときに元の会話の番を始めるのも、同じくマージの操作の一部として行う (`child_merged`)。起動時の後始末は、途中で止まったマージの失敗を記録するだけで、マージをやり直さない。画面も失敗の表示を出しただけで、自動でやり直さない
10. **端末と画面をまたぐこと**: マージの操作と結果はサーバーに 1 つだけ持ち、どの端末も同じ値を見る。マージの状態もサーバーに 1 つだけ持ち、どの端末も同じ段階と失敗の理由を見る。マージの要求を出した端末以外にも、`changed` で一覧と会話の更新を届ける
11. **並びと数え方**: マージ承認のカードは、ほかの工程のカラムと同じく、会話を作った時刻の新しい順に並べる。マージ承認のカードの作業時間は `features/work-monitor.md`「作業の状況の求め方」で求める。マージ中のカードもマージ承認のカラムで同じ並びのままにし、経過は `merging_started_at` から数える。マージの操作の時間は作業時間に数えない
12. **既存への波及**:
    - `conversation_stage_events` の `stage` に `merge_approval`、`trigger` に `merge` を足すと、工程の値を読む型とテストを合わせる
    - `report_conversation_stage` の入力に `issues` を足すと、ツールの入力の一覧を比べるテスト (`src/server/modules/conversation/adapter/http.test.ts`、`src/runner/modules/conversation/adapter/timeline-mcp.test.ts`、`src/runner/modules/conversation/adapter/codex-app-server.test.ts`) と、追加の指示の期待値を持つテストを合わせる
    - 一覧のカラムに `merge` を足すと、`src/shared/inbox/schema.ts`、`src/server/modules/inbox/domain/board.ts`、`src/front/components/board/inbox-board.tsx`、`src/front/phone/screens/ListScreens.tsx` のカラムの名前と見出し、`src/front/lib/inbox.test-support.ts` の見本、一覧とプロジェクトの画面のテスト、E2E (`e2e/inbox.spec.ts`) を合わせる
    - `conversations.stage` の値に `merge_approval` を足しても、既存の会話の工程とカラムは変わらない (移行は要らない)
    - 設計から実装への引き渡し (`features/design-implementation.md`) で、実装の会話が設計の会話の worktree を引き継ぐようにする。マージの承認の行の `worktree_id` はその worktree である
    - `features/runtime.md` の `origin` に `merge_conflict` と `child_merged` を足す。どちらも開発者の発言に数えず、確認・承認の根拠・題名の最初の指示に含めない
    - `merge_conflict` の発言の文言を比べる結合テスト (`src/runner/modules/conversation/adapter/merge-approval.integration.test.ts`) の期待値を新しい文言に合わせる
    - 元の会話への知らせは、`conversation_creations` の `target_id` から元の会話を引く。元の会話が削除されたら、`conversation_creations` の行が外部キーで消えるので知らせない
    - `conversation_merge_approvals` を消すのは、AI の知らせ・開発者の入力・マージの操作 (コンフリクト) のランナーと、手動のステータスを変える画面のサーバーと、開き直す画面のサーバーである。書くプロセスの分担は `features/runtime.md`「書くプロセスの分担」に足す
    - `conversation_merge_approvals` に進み具合と失敗の列を足すと、移行 (`0049_merge_progress.sql`) と `src/shared/db/schema.ts`、`src/runner/modules/conversation/adapter/merge-approval-store.ts`、`src/server/modules/inbox/adapter/inbox-repository.ts`、`src/server/modules/conversation/adapter/repository.ts` を合わせる。既存の行は列が空のままなので、見え方は変わらない
    - `conversation_parts` に `merge` を足すと、`src/shared/ipc.ts`、`src/runner/modules/conversation/usecase/runtime.ts`、`src/server/ws-hub.ts` の値とテストを合わせる
    - 会話の詳細と一覧のカードに `merge` を足すと、`src/shared/conversation/api.ts`、`src/front/lib/conversation/types.ts`、`src/front/lib/inbox.test-support.ts`、一覧と会話のテストの見本を合わせる
    - `docs/design/features/inbox.md`、`docs/design/features/phone.md`、`docs/design/features/runtime.md`、`docs/design/features/conversation.md`、`docs/design/DESIGN.md`、`docs/design/OVERVIEW.md`、`docs/design/USECASES.md` の記述と `docs/design/UI_SKETCH.html` の画面を合わせる
    - E2E (`e2e/merge-approval.spec.ts`、`e2e/phone.spec.ts`) の既存のマージの動線は、マージが終わるのを待ってから結果を確かめているため、表示の追加で期待値は変わらない。E2E はマージ中の表示を確かめない (進み具合は結合と単体で確かめる)
    - 一覧とプロジェクトのボードのカードの `m` でマージを開く操作を消す。`src/front/buffer/keymap/defaults.ts` の `m` は `board.mark` になり、`src/front/components/board/Board.tsx` の `board.merge` と `src/front/components/board/board-actions.ts` のインターセプタを消す。`CardActions` の `mergeConversation` と `src/front/desktop.tsx` の `rowActions.mergeConversation` も消す。`src/front/pages/inbox.test.tsx` のマージ承認のカードの `m` のテスト 2 本と、`mount` の `rows` の `mergeConversation` を消し、`e2e/merge-approval.spec.ts` を会話の画面の「マージする」ボタンでマージする流れに変える

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-093）AI が `merge_approval` を知らせると、会話の工程がマージ承認になり、一覧のカードがマージ承認のカラムへ移る | 結合 |
| （US-093）AI が `merge_approval` を issue の番号つきで知らせると、承認の記録にその番号と worktree の HEAD が保存される | 結合 |
| （US-093）会話の worktree に未コミットの変更が残っているあいだに AI が `merge_approval` を知らせると、ツールの失敗が返り、工程は変わらない | 結合 |
| （US-093）マージ承認の会話で開発者がマージすると、会話のブランチが手元の既定ブランチへ squash merge され、issue が閉じられ、工程が完了になる | 結合 |
| （US-093）origin があるときは、マージした既定ブランチを origin へ push する | 結合 |
| （US-093）origin の既定ブランチが進んでいるときは、取り込んでマージをやり直し、push する | 結合 |
| （US-093）origin の既定ブランチが進んでいて取り込むとコンフリクトするときは、マージを中止し、既定ブランチを origin の先端に進めて実装に戻す | 結合 |
| （US-093）origin と手元の既定ブランチが分かれていて push できないときは、マージを失敗として返し、手元の既定ブランチを戻して承認を残す | 結合 |
| （US-093）origin から既定ブランチを取得できないときは、マージを失敗として返し、手元の既定ブランチを戻す | 結合 |
| （US-093）merge_commit が入っていて既定ブランチの先端が merge_commit のときも、origin へ push する | 結合 |
| （US-093）マージ承認の会話で既定ブランチとコンフリクトすると、既定ブランチは変わらず、工程が実装に戻り、会話に main を取り込んで解くよう発言が届く | 結合 |
| （US-093）マージ承認の会話に開発者が指摘を送ると、工程が実装に戻り、承認の記録が消える | 結合 |
| （US-093）マージ承認のあとに worktree の HEAD が変わっているか、未コミットの変更があるときは、マージできない | 結合 |
| （US-093）issue を閉じられなかったときは、マージは完了し、閉じられなかった番号が応答と完了のメッセージに出る | 結合 |
| （US-093）マージが済むと、元の会話に `child_merged` の発言が届き、元の会話の工程は変わらない | 結合 |
| （US-099）元の会話が閉じているか、完了かペンディングの工程か、質問待ちか許可待ちか止まった状態か `idle` で判断待ちの質問があるなら、`child_merged` の発言を送らない | 結合 |
| （US-093）PC のマージ承認の会話の画面で「マージする」ボタンを押し、確認のモーダルで y を押すと、会話がマージされる | E2E |
| （US-093）スマホのマージ承認の会話の画面で「マージする」ボタンを押すと、確認なしで会話がマージされる | E2E |
| （US-093）マージ承認の会話で開発者がマージすると、マージが終わるまで、会話の状態と一覧のカードに、マージを始めた時刻、いまの段階、閉じている issue の番号が入る | 結合 |
| （US-093）マージ中の会話の画面には「マージしています…」と経過と段階の文が、一覧のカードには「マージ中 <経過>」と段階の文が、スマホの一覧の行には「マージ中 <経過> · <段階>」が表示される | 単体 |
| （US-093）マージ中は、会話の工程が完了になっていても、一覧のカードとスマホの一覧の行はマージ承認のカラム (セクション) に残り、マージが終わると完了へ移る | 結合 |
| （US-093）マージに失敗すると、失敗の理由が承認の記録に残り、会話の状態と一覧のカードに失敗の状態が入る | 結合 |
| （US-093）マージに失敗した会話の画面には、失敗の文と「もう一度マージする」が、一覧のカードとスマホの一覧の行には「マージに失敗しました」が表示される | 単体 |
| （US-093）マージに失敗したあと、もう一度マージすると、失敗の理由が消えてマージ中の表示に変わり、成功すると進み具合と失敗の表示が消えてカードが完了のカラムへ移る | 結合 |
| （US-093）マージ中のあいだは、会話の画面に「マージする」の操作が出ず、`:merge` でマージを開始できず、「マージしています。終わるまで待ってください。」と表示される | 単体 |
| （US-093）マージの途中でランナーが止まると、起動後に承認の記録に「マージの途中でランナーが止まりました。もう一度マージしてください。」が入り、もう一度マージできる | 結合 |
| （US-093）マージの応答が期限を過ぎても、マージが続いているあいだは失敗の表示を出さず、マージ中の表示を続ける | 単体 |
| （US-093）マージ中に同じ会話のマージの要求が届いたときは、「マージしています。終わるまで待ってください。」で失敗し、1 回目のマージが失敗しても自動で始まらない | 結合 |

- 結合は本物の SQLite、一時ディレクトリの本物の git のリポジトリ、`gh` の偽物で確かめる
- `gh issue close` の偽物は、閉じられた番号と失敗した番号を返すようにして、両方の結果を確かめる
- マージのコミットのメッセージは、取り込むコミットのメッセージが古い順に並び、merge のコミットのメッセージを含まないことを確かめる
- origin は、一時ディレクトリに作った本物の bare リポジトリで確かめる。origin の先端を進める変更は、別の clone から push して作る
- 進み具合の段階は、git と gh の偽物が返るまで待たせて、段階と issue の番号が変わることを確かめる
- 単体は、マージの状態を持たせた会話とカード、マージの状態を返す偽の API で確かめる

E2E 対象動線: （US-093）PC のマージ承認の会話の画面で「マージする」ボタンを押し、確認のモーダルで y を押すと、会話がマージされる

E2E 対象動線: （US-093）スマホのマージ承認の会話の画面で「マージする」ボタンを押すと、確認なしで会話がマージされる
