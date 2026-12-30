# worktree とターミナル

- 種別: 機能設計書
- 対象 UC: UC-013 (docs/design/USECASES.md)

## 何を作るか

プロジェクトの worktree を作り、使い終えたら消し、会話の作業場所でターミナルを開いてコマンドを実行する機能である。プロジェクトを開いていない画面では、ホームのディレクトリでターミナルを開く。

**使う人**: 開発者

**流れ**:

1. 会話を始めるときに worktree を作って始める。会話を完了にするか取り下げるか削除するか、実装のマージが済むと、使い終えた worktree を条件に従って消す
2. Space g で作業場所のターミナルを開き、コマンドを実行して出力を見る。プロジェクトの画面ではプロジェクトのディレクトリで、プロジェクトを開いていない画面 (一覧、設定、ヘルプなど) では、ホームのディレクトリで開く。ターミナルの画面は、白いアプリの中で暗い配色で出る
3. Ctrl+] で Normal モードに移り、色の付いた出力のまま Vim と同じキーで読む。箇所を選んで質問か指示をストックできる。i で入力に戻る
4. 別の画面へ移っても、左のツリーでプロジェクトを展開すると動いているターミナルが並ぶ。ホームのディレクトリのものは「ホーム」の下に並ぶ。ターミナルにフォーカスを置き、Enter で戻るか dd で終える

**主な決まり**:

- 開発者が作った worktree は、使う会話がすべて終了するか削除されるか、マージが済むと、変更が残っていなければ消える。消えた worktree の会話に続きを送ると同じ場所に作り直す (BR-059、BR-032、BR-128)
- 未コミットの変更か未 push のコミットがある worktree は消さず、開発者が終了したときに残りを伝える。完了と削除では、アプリが作ったブランチを変更が既定ブランチに入っていればローカルとリモート (origin) から消す。取り下げではブランチを残す。設計完了でも同じ条件を当て、実装の会話が引き継いでいるあいだは残す
- 実装のマージが済むと、その会話の worktree とブランチを、完了にしたときと同じ条件で自動で消す。会話は完了の工程のまま残り、設計完了の工程で開いている設計の会話があっても消す。片付ける前に開発者が入力を送ったときは消さない
- ターミナルは、会話が動いているディレクトリか、プロジェクトのディレクトリで開く。会話もプロジェクトも決まらない画面では、ホームのディレクトリで開く (BR-060)
- 分割ウィンドウでターミナルを開ける。同じ作業ディレクトリのターミナルが既に別の分割ウィンドウにあれば、新しい分割を作らず、その分割ウィンドウに移る。操作中の分割ウィンドウにあれば何もしない (BR-160)
- ターミナルの入力中は、キーを中のプログラムへ送る。Ctrl+] (割り当てを変えられる) で Normal モードに戻り、Ctrl+[ は Esc としてプログラムへ送る (BR-061、BR-062)
- 画面を閉じても、ターミナルのプログラムは動き続け、ツリーの行から開き直すと続きが出る。画面のサーバーを入れ替えると終わり、接続範囲とオリジンの規則を適用する

## 部品と設計手法

本書を変える設計が触る部品だけを挙げる。

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| ブランチを消すかの判定 (「ブランチを消す」) | デシジョンテーブル | 状態機械: 1 回の削除の中で条件を順に確かめるだけで、出来事で状態が移らない |
| マージが済んだときの片付け (「マージが済んだときの片付け」) | シーケンス | 状態機械: 片付けは 1 回の処理で条件を順に確かめて消すだけで、出来事で状態が移らない。重なりは依頼の行と worktree の共有排他で扱う |
| 消した worktree を作り直す (「消した worktree を作り直す」) | シーケンス | 状態機械: 会話の作業場所は worktree の中とプロジェクトのディレクトリの 2 つで、移るきっかけも消すと届けるの 2 つしかない。守る約束は、画面のサーバーが消して印を入れ、ランナーが作って戻す順序と、途中で失敗したときの扱いである |
| ツリーからターミナルを開く・終える | なし | 状態機械: ツリーの表示は `features/inbox.md`「左のツリー」、終了の確認は `features/buffer-ui.md`「y / n の確認」に従う |

## 特性と検証

| 特性 | プレイブック | やりたいこと | 手段 | 考慮すべきこと | 検証 |
| --- | --- | --- | --- | --- | --- |
| 同時実行・二重実行 | `concurrency.md`「いつ選ぶか」「よくある手段と考慮すべきこと」「検証の手順」 | マージが済んだときの片付けが、完了・取り下げの操作・開発者の入力・worktree の作り直しと重なっても、続けて作業する会話の worktree を消さず、依頼を失わない | 排他のロック (worktree 単位の共有排他)、状態を 1 か所で決める (`conversation_merge_approvals.cleanup_requested_at`)、冪等な操作と再試行 (削除の途中経過の記録と起動時の処理)、TLA+ のモデル検査 | ロックの取る順と循環、取れないときの待ち、状態を写さないこと、途中で落ちたときの後始末、マージが済む・入力が届く・片付ける・作り直す・完了・取り下げ・起動し直すの順序の入れ替わり | 条件: `docs/design/verification/merge-cleanup/MergeCleanup.tla` を TLC で検査する。状態は worktree の有無 (`present` / `removed`)、工程 (`none` / `done` / `reply`)、依頼 (`none` / `pending` / `handled`)、排他を持つ処理 (`free` / `cleanup` / `restore` / `close`)、検査の通過、入力が片付けの前に届いたか、AI に届けたか、終了したかとする。手順: `docs/design/verification/merge-cleanup/README.md` のコマンドで `full.cfg` と、守りたい仕組みを 1 つずつ外した `afterreply.cfg` (工程が完了でなくても消す)・`nolock.cfg` (入力を排他を取らずに記録する)・`deliver.cfg` (worktree が無くても AI に届ける)・`norequest.cfg` (依頼が無くても片付ける) を流す。合格の基準: `full.cfg` で `InputKeepsWorktree`・`DeliveredHasWorktree`・`RemovedOnlyAfterMerge` と `NoDeadlock` が成り立ち、`afterreply.cfg` と `nolock.cfg` で `InputKeepsWorktree`、`deliver.cfg` で `DeliveredHasWorktree`、`norequest.cfg` で `RemovedOnlyAfterMerge` が成り立たない。あわせて `CI=1 vp test --run src/shared/workspace/worktree-safety.test.ts src/shared/workspace/worktree-branch.test.ts src/server/modules/workspace/usecase/merge-cleanup.test.ts src/server/modules/conversation/adapter/lifecycle-worktree.test.ts src/front/lib/lifecycle/ending-worktree.test.ts src/runner/modules/conversation/adapter/merge-approval.integration.test.ts src/runner/modules/conversation/adapter/pr-merge.integration.test.ts` を流し、片付けと完了・取り下げの操作・開発者の入力・作り直しが重なったときの結果と、起動したときとつなぎ直したときに依頼が残っていれば処理することを確かめる。`unknown` のあと 30 秒で試し直すことは、偽物の時計で確かめる |
| 外部依存・障害 | 未整備 (一般の手順で書く) | リモートのブランチを消すときに origin に届かなくても、worktree とローカルブランチの削除を取り消さず、残した理由を残す | リモートの先端を `git ls-remote` で確かめ、`git push --force-with-lease` で先端が変わっていないときだけ消す。失敗は残す側に倒す | 失敗の理由を残す、先端が変わったときに消さない、消せなかったときにローカルも残す、origin が無いプロジェクトではローカルだけ消す | 条件: 一時ディレクトリの本物の bare リポジトリを origin にした `src/server/modules/workspace/adapter/git-cli.test.ts` と、git の Port の偽物を使う `src/shared/workspace/worktree-branch.test.ts` を流す。手順: リモートのブランチが手元と同じ先端のとき、リモートの先端が違うとき、origin が無いとき、origin に届かないときを確かめる。合格の基準: 同じ先端のときだけリモートのブランチと手元の追跡ブランチが消え、違うときと届かないときはローカルにもリモートにも残って理由を返す。origin が無いときはローカルだけ消す |

当てはまらないと確認した特性:
- 性能 (1 回の片付けで扱うのは 1 つの worktree と 1 本のブランチで、件数の多いデータを扱わない)
- セキュリティ (認証・権限・外部からの入力の扱いを変えない。git の操作はこれまでと同じ利用者の権限で行う)
- アクセシビリティ (画面の構造・操作・入力欄は変えない。終了したあとに出すメッセージの理由の文だけを変え、画面の単体テストで確かめる)
- データ量・境界 (依頼の行はマージが済んだ会話ごとに 1 行で、上限を設ける必要が無い)

## 入出力と振る舞い

### この機能の前提

- worktree の作成と削除、ターミナルは、画面のサーバーが行う。消した worktree の作り直しと、CLI 履歴の引き継ぎに必要な worktree の作成、定期タスクの配達で新しい会話を作るときの worktree の作成は、ランナーが行う。いずれも「作る場所と名前」と「消す」の規則に従う (`features/conversation-resume.md`、`features/scheduled-tasks.md`「新しい会話の作成と最初の指示の配達」)。会話を始めるときの worktree の作成は裏で行い、作成中の会話の操作は `features/worktree-preparation.md` に従う
- 擬似端末は `node-pty`、画面の端末は xterm.js で作る。`node-pty` はビルドの成果物に入れず、`node_modules` から読み込む。導入のあとの実行権限の付与は DESIGN.md「既知の制約」参照
- 分割ウィンドウ、y / n の確認と、キーの割り当ての変え方は `features/buffer-ui.md` に従う
- ターミナルの Normal モードは、入力のモードと同じ端末の表示の上で、Vim と同じキーで操作する (`features/buffer-ui.md`「ウィンドウの作り分け」)。キー・カーソル・選択の決まりは `features/buffer-ui.md`「ターミナルの Normal モード」が正本である
- ストックの持ち方と送り方は `features/stock-thread.md` に従う

### 作る場所と名前

- worktree は `<プロジェクトのパス>/.claude/worktrees/<名前>` に作る。Claude Code が worktree を置く場所と同じにする
- 作る前に、リポジトリの `.git/info/exclude` に `.claude/worktrees/` が無ければ足す。プロジェクトの `.gitignore` は変えない

名前とブランチ:

| 作るもの | 名前 | ブランチ | 正本 |
| --- | --- | --- | --- |
| 会話を始めるときに名前を指定して作る worktree (`POST /api/conversations` の `new_worktree` の `name`) | 指定した名前 | 名前と同じ | 本書 |
| 会話を始めるときに名前を省いて作る worktree (`features/conversation.md` の `new_worktree`) | `chat-<YYYYMMDD-HHMM>` (作った時刻)。同じ名前の worktree かブランチがあれば、`-<k>` (k は 2 から、空いている最小の数) を付ける | 名前と同じ | 本書 |
| 設計から実装へ引き渡すときの worktree (設計の会話が worktree で作業していないときだけ作る) | 上と同じ自動の名前で、既存のブランチは使わない | 名前と同じ | `features/design-implementation.md`「作成と配達の順」 |
| AI が新しい会話を作るときの worktree | 上と同じ自動の名前で、既存のブランチは使わない | 名前と同じ | `features/conversation-creation.md`「作成と配達の順」 |
| 定期タスクが新しい会話を作るときの worktree | 上と同じ自動の名前で、既存のブランチは使わない | 名前と同じ | `features/scheduled-tasks.md`「配達先」 |

- 名前を指定して作るとき、名前は 1〜60 字で、英数字と `.`、`_`、`-` だけを使う。先頭は英数字とし、`.lock` で終わる名前と `main` は使えない
- `mantra` と `sukuna` も使えない。アプリが改善案の反映のときに作る PR 用のブランチ (`mantra/improve-<改善案の id>`。`features/improvements.md`「基準を直す案の反映」) と、既存のブランチ (`sukuna/issue-*` など) があると、同じ名前のブランチを git が作れないためである
- 設計から実装に移るときは、設計の会話が worktree で作業していればその worktree とブランチを引き継ぎ、新しく作らない。そうでないときは手元の既定ブランチの `base_commit` から作る。AI が新しい会話を作るときは、手元の既定ブランチ (`refs/heads/<既定ブランチ>`) の先端から作る。どちらも `git fetch` と `origin/<既定ブランチ>` は使わず、取得の失敗のメッセージ (`notice`) も出さない
- 会話を始めるときに worktree を作る (`new_worktree`) 場合と、定期タスクが新しい会話を作るときは、`git fetch origin <既定ブランチ>` のあと `origin/<既定ブランチ>` から作り、取得に失敗するか 5 秒を超えたら手元の既定ブランチから作る。定期タスクでは、取得に失敗したときに会話の本文の末尾に注意の行を出し、会話と同じ取引で `worktree_preparations` の行 (状態 `ready`、注意の文) を保存する (`features/scheduled-tasks.md`「配達先」)
- 取得に失敗したときの注意の文「GitHub から取得できなかったので、手元の既定ブランチから worktree を作りました」は、作成が終わったあとに会話へ出す (`features/worktree-preparation.md`「進み具合と注意」)。定期タスクでは会話の本文の末尾に出す
- 指定できる既定ブランチは `features/project-settings.md`「設定の項目」に従う
- 名前を指定して作るとき、同じ名前のブランチがあり、どの worktree でも開かれていなければ、そのブランチで作る。このとき `worktrees.branch_created` を偽にし、ブランチはアプリが作ったものとして扱わない。ブランチを新しく作ったときは真にする。既存のブランチを使うときは fetch を行わず、`notice` は `null` にする
- 本書の作る処理は、作った後に依存の導入などのコマンドを自分で実行しない。`git worktree add` が実行するリポジトリのフック (post-checkout など) は、そのまま実行される

### 消す

消す要求を受けたら、次の順に確かめ、1 つでも当てはまれば消さずに理由を返す。

| 順 | 当てはまるもの | 返す文の例 |
| --- | --- | --- |
| 1 | プロジェクトのディレクトリそのもの | 「プロジェクトのディレクトリは消せません」 |
| 2 | この worktree で会話の AI が動いている (作業中、質問か許可の確認を待っている) | 「予約 API の壁打ち の AI が動いています。止めてから消してください」 |
| 3 | git でロックされている | 「この worktree はロックされています: <理由>」 |
| 4 | 未コミットの変更がある (追跡していないファイルを含む。無視するファイルは数えない) | 「未コミットの変更があるため消していません (src/a.ts ほか 2 件)」 |
| 5 | 未 push のコミットがある | 「未 push のコミットがあるため消していません」 |

未 push のコミットは、worktree の HEAD から辿れるコミットのうち、変更がまだ既定ブランチにもリモートのブランチにも入っていないものとする。次の順に数える。

1. HEAD から辿れて、どのリモートのブランチにも、手元の既定ブランチにも、merge 済みの PR の先頭のコミットにも、マージ承認済みのコミットにも含まれないコミットを集める (`git rev-list HEAD --not --remotes refs/heads/<既定ブランチ> <merge 済みの PR の head_commit>... <マージ承認済みのコミット>...`)。リモートの無いプロジェクトでは、既定ブランチに入っていないコミットになる
2. 1 のうち、同じ変更のコミットが既定ブランチにあるものを除く (`git cherry <既定ブランチ> HEAD` で先頭が `-` の行)。rebase してから push したときに当たる
3. 2 で残ったコミットがあっても、HEAD を既定ブランチへ merge した結果の tree が既定ブランチの tree と同じなら、0 とする (`git merge-tree --write-tree <既定ブランチ> HEAD`)。複数のコミットを squash で merge したときに当たる
4. 3 で 0 にならなければ、2 で残ったコミットの数を未 push の数とする

- 2 と 3 で比べる既定ブランチは、手元の `refs/heads/<既定ブランチ>` と `refs/remotes/origin/<既定ブランチ>` とする。どちらかに入っていれば、入ったとみなす
- 比べる前に fetch はしない。取得していない変更は入っていないとみなすので、消さない側に倒れる
- 1 で除く merge 済みの PR は、その worktree を作業ディレクトリにしている会話 (`conversations.worktree_id` がその worktree。終了した会話を含む) に結びついた PR のうち、`state` が `merged` のものである。それぞれの `head_commit` (`features/conversation-stage.md`「PR の確認」) から辿れるコミットは、未 push と数えない
- 1 で除くマージ承認済みのコミットは、その worktree を作業ディレクトリにしている会話 (終了した会話を含む) の `conversation_merge_approvals` の行のうち、`merged_at` があるものの `commit` である。`commit` から辿れるコミットは、未 push と数えない。手元の既定ブランチで squash merge した後に既定ブランチが同じ行を変えると、3 の merge が衝突し、入ったと分からなくなるためである (`features/merge-approval.md`)
- `head_commit` が空の PR と、`head_commit` のコミットが手元のリポジトリに無い PR は、除く材料に使わない
- 3 の merge は、利用者の merge driver・属性・merge の設定を使わずに行う (DESIGN.md「既知の制約」の `git merge-tree`)。衝突したら、入っていないとみなす

決定: 変更が既定ブランチに入ったコミットは、ハッシュが違っても未 push と数えない
理由: rebase してからの push と squash の merge は、同じ変更を別のコミットとして既定ブランチに入れる。ハッシュだけで数えると、作業を終えた worktree を、会話を完了にしたときの片付けで消せない
採らなかった案: 消すときに強制の指定を使う (本当に入っていない変更も消える)

決定: 会話に結びついた merge 済みの PR の先頭のコミットに含まれるコミットは、未 push と数えない
理由: PR を merge したあとにブランチを消す運用 (`gh pr merge --delete-branch` など) では、リモートのブランチが消え、squash で merge したコミットは既定ブランチと別のハッシュになる。そのあとで既定ブランチが同じ行を変えると、3 の merge が衝突し、入ったと分からない。PR の先頭のコミットで照合しないと、会話の worktree をいつまでも消せない
採らなかった案: 3 の判定だけに任せる (merge のあとに既定ブランチが同じ行を変えると消せなくなる)

- 表の 1〜5 の判定は、`src/shared` の 1 つの関数に置く。この関数は入出力を持たず、表の 1〜5 の材料を受け取り、消してよいかと理由を返す。git で材料を集めるのは画面のサーバーの Port である
- 未 push の数 (上の 1〜4) は、画面のサーバーの git の Port が数える
- 消せるときは、その worktree で開いているターミナルを終わらせ、`git worktree remove <パス>` で消す。強制の指定は使わない
- 画面のサーバーが消すのは、worktree のフォルダと Git の worktree 登録と、アプリが作ったブランチである。ブランチは下の「ブランチを消す」の手順で消す
- 画面のサーバーは、worktree 単位の共有排他を取得してから、会話の状態を最終検査する。物理削除と会話の移動が終わるまで排他を保ち、会話の開始・再開も同じ排他を使う
- 画面のサーバーは、現在の HEAD と、その HEAD が指すブランチの参照をロックする。検査した先端とブランチが変わっていないことを確かめてから worktree を消す。状態が変わっていれば消さない
- worktree のフォルダを消したら、`worktrees.removed_at` の記入と会話の移動を同じトランザクションで行う。その worktree を作業ディレクトリにしていた会話は、プロジェクトのディレクトリへ移し、`worktree_id` を空にする。消した worktree の `origin` が `user` なら、同じ更新で会話の `removed_worktree_id` に消した worktree の id を入れる (「消した worktree を作り直す」)。トランザクションは、組み立て時に渡す Unit of Work をユースケースが呼び出す
- 画面のサーバーは、削除の途中経過を `.git/mantra-worktree-removals/<worktree の id>.json` に置く。フォルダが無くても Git の管理ディレクトリの識別情報を保存する。物理削除が済んだ記録は、DB 更新の成否にかかわらず保存する。フォルダを消した後の DB 更新に失敗しても、この記録を読んで同じ削除要求を再試行できる
- 再試行では、既に消えた Git の記録を処理済みとして扱う。同じパスに作り直された別の worktree やフォルダがあれば触らずに拒否する。全て終わったら途中経過の記録を消す
- フォルダが外で消されて git の記録だけが残る worktree は、一覧の `missing` を真にする。完了・取り下げ・削除のときの削除では、git の記録だけを片付ける (`git worktree prune`)

#### ブランチを消す

worktree を消したら、続けてその worktree のブランチを消す。消すのは、アプリが作ったブランチ (`worktrees.branch_created` が真) で、変更が既定ブランチに入っているときだけである。ローカルとリモート (origin) の両方から消す。取り下げ (`withdrawn`) のときは、アプリが作ったブランチも含めて消さない。

この手順は、画面のサーバーの削除が使う。画面のサーバーの削除は、会話を完了にしたときと削除したときの削除と、マージが済んだときの片付けである (取り下げたときはブランチを消さない)。

次の順に確かめ、当てはまったところで止める。

| 順 | 当てはまるもの | 起きること | 残した理由の文 |
| --- | --- | --- | --- |
| 1 | `branch_created` が偽 | 何もしない。アプリが作っていないブランチを開いた worktree である | (伝えない) |
| 2 | ブランチ `refs/heads/<worktrees.branch>` が無い | 何もしない | (伝えない) |
| 3 | ほかの worktree がそのブランチを開いている | 残す | 「ほかの worktree で開いているため残しました」 |
| 4 | ブランチの先端に、既定ブランチに入っていないコミットがある | 残す | 「マージされていない変更があるため残しました」 |
| 5 | origin があり、リモートのブランチの先端が最初に読んだ先端と違う | 残す | 「リモートのブランチが手元のブランチと違うため残しました」 |
| 6 | 最初に読んだ先端から変わった、または git が失敗した (5 秒の上限を過ぎたときを含む) | 残す | 「ブランチを消せませんでした: <git の出力の最初のエラーの 1 行>」。先端が変わったときは「確かめているあいだにブランチが変わったため残しました」。5 秒の上限を過ぎたときは「ブランチを消せませんでした: リモートの応答がありませんでした」 |
| 7 | どれにも当たらない | 消す。origin がありリモートのブランチがあるときは `git push --force-with-lease=refs/heads/<ブランチ>:<最初に読んだ先端> origin --delete <ブランチ>` でリモートのブランチを消す (先端が変わっていれば git が断る)。続けて `git update-ref -d refs/heads/<ブランチ> <最初に読んだ先端>` でローカルのブランチを消し、そのブランチの設定 (`branch.<ブランチ>` の節) を `git config --remove-section` で消す。同じ名前で作り直したブランチが、古い上流を引き継がないためである | (伝えない) |

- 4 の未マージの数え方は、上の「消す」の 1〜4 を、`git rev-list` の `--not` から `--remotes` を外して数える。リモートのブランチにだけ入っているコミットも、既定ブランチに入っていなければ未マージと数える。リモートのブランチも消すので、そのブランチにだけ残る変更を消さないためである。`git cherry` と `git merge-tree --write-tree` の手順は同じである
- `git rev-list` の `--not` に渡す既定ブランチの参照は、`git rev-parse --verify --quiet` で確かめ、存在するものだけを渡す (「消す」の 1〜4 と同じ)。除く材料の merge 済みの PR の `head_commit` とマージ承認済みのコミットも、手元に存在するものだけを使う
- 5 と 7 でリモートを見るのは、`git remote` に `origin` があるときだけである。リモートのブランチは `git ls-remote --heads origin refs/heads/<ブランチ>` で確かめる
- リモートの確認 (`git ls-remote`) と削除 (`git push`) は、5 秒で打ち切る (取得の上限と同じ扱い)。打ち切ったときは 6 の扱いにして残す。worktree 単位の排他を持ったまま行うので、長く待たない
- 7 でリモートのブランチを消せなかったときは、ローカルのブランチも消さずに残し、「リモートのブランチを消せませんでした: <git の出力の最初のエラーの 1 行>」を理由の文にする。先端が変わって断られたときは「確かめているあいだにブランチが変わったため残しました」とする
- リモートのブランチを消したあとでローカルのブランチを消せなかったときは、ローカルに残ったことを画面のサーバーのログに残し、「ブランチを消せませんでした: <git の出力の最初のエラーの 1 行>」を理由の文にする
- `git push --delete` は成功すると手元の追跡ブランチ (`refs/remotes/origin/<ブランチ>`) も消す。残っていれば `git update-ref -d refs/remotes/origin/<ブランチ>` で消す
- origin が無いプロジェクトと、origin にリモートのブランチが無いときは、ローカルのブランチだけを消す
- ふつうは worktree の HEAD がそのブランチなので、worktree を消せればブランチも消せる。3〜6 で残るのは、worktree の中で別のブランチに切り替えていたときなどである
- ブランチを消すのは、worktree のフォルダを消し、DB を更新し、HEAD と参照のロックを外したあとである。消せなくても、worktree の削除は取り消さない
- 削除の途中経過の記録には、ブランチの段を入れない。ブランチを消す前にプロセスが止まると、ブランチは残る
- 残したブランチを、アプリは後から消し直さない。開発者が git で消す
- 会話を取り下げたときは、この表で確かめずにブランチを残す。アプリが作ったブランチも残し、応答の `keptBranch` の理由は「取り下げではブランチを残します」とする。アプリが作ったブランチが無ければ `null` にする。完了にしたときに残したことは、応答の `keptBranch` で返す (`features/conversation-lifecycle.md`「POST /api/conversations/:id/complete」「POST /api/conversations/:id/withdraw」)
- 会話を削除したときと、マージが済んだときの片付けでは、応答の先が無いので、残したことを画面に出さず、画面のサーバーのログに残す

決定: worktree を消したら、アプリが作ったブランチも、変更が既定ブランチに入っているときだけローカルとリモートから消す
理由: 使い終えたブランチを溜めないためである。既定ブランチに入っていない変更が残るブランチは、消すと変更を失うおそれがある。消した worktree を作り直すとき (「消した worktree を作り直す」) も、同じ名前のブランチが残っていなければ元の名前で作れる
採らなかった案: ブランチを残す (使い終えたブランチが worktree の数だけ溜まる)。アプリが作っていないブランチも消す (開発者が自分で作ったブランチが消える)。未マージのブランチも消す (push 済みでマージされていない変更を失う)

### マージが済んだときの片付け

マージ承認のローカルマージか、PR を出して CI がパスしたときのマージが済むと、その会話の worktree とブランチを、完了にしたときと同じ条件で消す。会話は完了の工程のまま残る。

片付けの依頼と処理:

1. ランナーは、マージが済んだことを記録するトランザクションで、`conversation_merge_approvals.cleanup_requested_at` に時刻を入れる (`features/merge-approval.md`「マージの手順」「PR を出して CI がパスしたらマージする」)
2. ランナーは、記録のあと、画面のサーバーに知らせ `merge_completed` を出す (`features/runtime.md`「ランナーからの知らせ」)
3. 画面のサーバーは、知らせを受けたときと、ランナーとつなぎ直したときと、起動したときに、`cleanup_requested_at` が入っている行を読み、その会話の worktree を消す
4. 画面のサーバーは、処理が終わったら、消せたとき・残したとき・何もしないと決めたときは、処理の前に読んだ `cleanup_requested_at` の値と同じときだけ空にする。`unknown` のときは残す

消すかは次の順に確かめ、1 つでも当てはまれば消さずに残す。1 と 3〜5 は worktree 単位の排他の中で確かめ、続けて消す。

| 順 | 当てはまるもの | 結果 |
| --- | --- | --- |
| 1 | 会話が削除されている、取り下げている、工程が完了でない、会話の `worktree_id` が承認の行の `worktree_id` と違う、または承認の行に `merged_at` が無い | 何もしない (依頼を空にする) |
| 2 | 承認の行の `worktree_id` の worktree の記録に `removed_at` が入っている | 何もしない (依頼を空にする) |
| 3 | 終了していないほかの会話が、その worktree を作業ディレクトリにしている。設計完了の工程の会話と、そのスレッドは数えない | `shared` (依頼を空にする) |
| 4 | その worktree を作業ディレクトリにしている終了していない会話に、生きている裏のタスクがある | `blocked` (依頼を空にする) |
| 5 | 「消す」の表の 1〜5 のどれか | `blocked` (依頼を空にする) |
| 6 | 排他を取れない、確かめているあいだに worktree の HEAD かブランチが変わった、git が失敗した | `unknown` (依頼を残す) |
| 7 | どれにも当たらない | 消す (`removed`)。「消す」と「ブランチを消す」の手順に従う。依頼を空にする |

- 対象の worktree は、承認の行の `worktree_id` が指す worktree である。会話の `worktree_id` ではなく承認の行から読む。worktree を消したあとに会話の `worktree_id` が空になっても、依頼の行から対象が分かる
- 排他は、その worktree の id で取る。取れなければ 100 ms ごとに取り直し、5 秒で打ち切る。取れなければ `unknown` として依頼を残す
- 1 の確認は、知らせを受けたときと、排他を取ったあとの 2 回行う。開発者が入力を送ると、工程が完了でなくなり、依頼も同じトランザクションで空になる。そのときは片付けない
- `unknown` の依頼は残し、30 秒後に試し直す。起動したときと、ランナーとつなぎ直したときにも試す。知らせを受け取れなかったときや、ランナーが記録のあと知らせを出す前に止まったときも、つなぎ直したときか起動したときに処理する
- 会話が取り下げているときは、終了の操作の片付けの結果を後から覆さないため、何もしない (依頼を空にする)
- CLI の履歴から会話を引き継いで保護を付けた worktree (`keep_after_conversation`) は、会話を完了・取り下げ・削除したときも残す (`features/conversation-resume.md`「CLI の会話を開く」)
- 消すと、worktree を作業ディレクトリにしていた会話はプロジェクトのディレクトリへ移る (「消す」)。画面のサーバーは、移した会話に `conversation_parts` (`workspace`) を配り、`inbox` の `changed` を送る
- 消せなかったときは、画面に新しいメッセージを出さず、画面のサーバーのログに結果と理由を残す
- 起動したときに処理するのは、`cleanup_requested_at` が入っている行である。すでにマージが済んだ会話の worktree とブランチを、アプリは後から消し直さない (依頼の行が無いため処理しない)
- 画面のサーバーが途中で止まったときは、依頼の行が残るので、起動後に処理する。worktree の削除の途中で止まったときは、削除の途中経過の記録から再試行する

決定: マージが済んだら、完了にするのを待たずに worktree とブランチを消す
理由: マージが済んだ会話の worktree とブランチを溜めないためである。マージが済めば、変更は既定ブランチに入っている
採らなかった案: 会話を完了にしたときだけ消す (完了しない会話の worktree が残る)。完了の知らせや、外部でマージされた PR でも消す (マージの操作の結果と、AI の知らせだけで完了になった会話を区別しない)

### 消した worktree を作り直す

worktree が消えた会話に開発者が何かを送ると、ランナーは指示を届ける前に worktree を作り直す (BR-128)。作るのは消した worktree と同じパスで、会話の作業ディレクトリもそこへ戻す。

- 対象は、`conversations.removed_worktree_id` が入っている会話である。画面のサーバーが worktree を消すと、その worktree を作業ディレクトリにしていた会話 (開発者が始めた会話とスレッド) に、消した worktree の id が入る (上の「消す」)
- 入れるのは、`<プロジェクトのパス>/.claude/worktrees/` の下の worktree を消したときだけである。一覧が見つけた、アプリの外の場所にある worktree は作り直さない
- 印のある会話からスレッドを分岐するときは、分岐の前に、元の会話の 1 列の処理の中で下の 1〜6 を行う。元の会話を作り直した worktree へ戻してから、戻した作業ディレクトリでスレッドの行を作る
- 作り直せなかった (6) ときは、スレッドの行に元の会話の `removed_worktree_id` を写す。スレッドは、次に指示を届けるときに作り直しを試す
- 作り直すのは、ランナーが会話に指示を届ける直前である (`features/runtime.md`「Agent SDK を包む Port」の配達)。指示の送信、ストックの送信、再開、回答を送る、届く前の指示、利用枠が戻ったときの再開が当たる。会話を開いただけでは作らない
- 配達がプロジェクトの登録を確かめたあとに作る。登録を解除したプロジェクトでは作らない
- 会話の `worktree_id` が空で、`cwd` がプロジェクトのディレクトリのときだけ作る。どちらかが違えば、`removed_worktree_id` を空にして作らない

ランナーは、会話ごとの 1 列の処理の中で、消した worktree の id の排他 (worktree 単位の共有排他。「実装の配置」の `WorktreeActivity`) を取り、次の順に進める。排他は取れるまで待たずに断られるので、100 ms ごとに取り直す。5 秒で取れなければ 6 の扱いにする。元の会話とスレッドが同時に作り直そうとしたときは、後の側が取り直すあいだに先の側が終わり、後の側は 1 で先の側の worktree を見つける。

1. 同じパスに、消していない worktree の記録があるかを見る
   - 記録があり、Git の一覧にもフォルダにもあれば、新しく作らずにそれを使い、5 へ進む。同じ worktree を使っていたスレッドか元の会話が先に作り直したときと、同じ名前の worktree が別の会話で作られたときに当たる
   - 記録があり、Git の一覧にもフォルダにも無ければ、その記録の `removed_at` に時刻を入れてから 2 へ進む。前の作り直しが 4 と add のあいだで止まったときに当たる
   - 記録があり、Git の一覧かフォルダの片方にだけあれば、6 の扱いにする
2. 作る元を決める。元にするものと `.git/info/exclude` の扱いは「作る場所と名前」と同じにする。`git fetch origin <既定ブランチ>` のあと `origin/<既定ブランチ>` から作る。取得が 5 秒で終わらないか失敗したら、手元の既定ブランチから作る。消した worktree のブランチは使わない
3. ブランチの名前は、パスの最後のディレクトリの名前 (worktree の名前) とする。手元のブランチ (`refs/heads/<名前>`) かリモートのブランチ (`refs/remotes/*/<名前>`) に同じ名前があれば、`-<k>` (k は 2 から、どちらにも無い最小の数) を付ける。パスと worktree の名前は変えない
4. `git worktree add` の前に、`worktrees` に `origin = user`、`branch_created` を真にした行を足す。足すときは一意の制約 `worktrees (project_id, path)` に頼る。先に足した行があれば、排他を外して 1 からやり直す。足したら、足した行の id の排他も取り、5 まで保つ。画面のサーバーが、作っている途中の worktree を消さないためである。続けて `git worktree add -b <ブランチ> <パス> <元>` で作る。add に失敗したら、足した行の `removed_at` に時刻を入れて 6 へ進む
5. 1 つのトランザクションで、使う worktree の記録の `removed_at` が空であることを確かめ、`removed_worktree_id` がこの会話と同じ会話をまとめて戻す。`removed_at` が入っていれば 6 の扱いにする。戻すのは、`worktree_id` が空で、`cwd` がプロジェクトのディレクトリで、AI が動いていない (`working` / `waiting_answer` / `waiting_permission` でない) 会話と、指示を届けるこの会話である。戻す会話は、`cwd` を作った worktree のパスに、`worktree_id` をその id にし、`removed_worktree_id` を空にする。戻さなかった会話は印を残し、次に届けるときに 1 で同じ worktree を見つけて戻る。コミットしたら、戻した会話ごとに会話の変化を配信する
6. 作れなければ (パスにほかのフォルダがある、git が失敗した)、プロジェクトのディレクトリのまま指示を届ける。`removed_worktree_id` は残し、次に届けるときに作り直しを試す。失敗の理由はランナーのログに残す

- 作り直しは、送信を受け付ける前に行う。受付の期限 (`features/runtime.md`「画面のサーバーからランナーへの操作」の 10 秒) を過ぎると、送信は 503 になる。できた worktree は残り、次に送ったときに 1 で使う
- 作り直した worktree は、開発者が作った worktree と同じに扱う。会話を完了にするか取り下げるか削除すると、同じ条件で消える (`features/conversation-lifecycle.md`「終了した会話の worktree を消す」)

決定: 消した worktree と同じパスに作り直す
理由: Claude Code は会話の記録を、会話を始めた作業ディレクトリごとのフォルダ (`~/.claude/projects/<パスの / と . を - にした名前>/`) に置く。worktree で始めた会話なら、同じパスで続ければ、記録のフォルダと作業ディレクトリが食い違わない。プロジェクトのディレクトリで続けると、AI の変更が開発者の作業ツリーに混ざる
採らなかった案: プロジェクトのディレクトリで続ける (AI の変更が開発者の作業ツリーに混ざる)。新しい名前の worktree を作る (記録のフォルダと作業ディレクトリが食い違う)

決定: 作り直す worktree は、消した worktree のブランチではなく、既定ブランチの最新から作る
理由: 再開で要るのは会話の文脈で、古い作業の状態ではない。消した worktree の変更は既定ブランチかリモートのブランチに入っており、古いブランチの上で続けると、既定ブランチより遅れた内容で作業することになる
採らなかった案: 消した worktree のブランチが残っていれば、それを開く (遅れた内容で作業が始まる)

### 書くプロセス

`worktrees` の行は、画面のサーバーが作る。サーバーは一覧で見つけたアプリの外で作った worktree も `origin = user` で登録する。ランナーは、消した worktree の復元と CLI 履歴の引き継ぎと定期タスクの配達で新しい会話を作るときに `origin = user` の行を作る。引き継ぐときの登録と保護は `features/conversation-resume.md`「CLI の会話を開く」に従う。

- 消した worktree を作り直すランナーは、`git worktree add` の前に `worktrees` の行を足す。add に失敗したら、その行の `removed_at` に時刻を入れる。一覧が、作っている途中の worktree を、アプリが作っていない worktree として記録しないためである
- 行を足すときは、一意の制約 `worktrees (project_id, path)` (`removed_at` が空の行だけ。DESIGN.md「データスキーマ」) に頼る。一覧を 2 つの端末から同時に開いても、同じ worktree の行は 1 つになる

- `removed_at` は消したプロセスが書く。`removed_at` が空のときだけ書く条件で更新する (DESIGN.md「データスキーマ」)
- 消した worktree を作業ディレクトリにしていた会話の `cwd`、`worktree_id`、`removed_worktree_id` は、画面のサーバーが書く。ランナーも書く列なので、`cwd` が消した worktree のパスのときだけ書く条件で更新する
- 作り直した worktree へ会話を戻すときは、ランナーが `cwd`、`worktree_id`、`removed_worktree_id` を書く。`worktree_id` が空で `cwd` がプロジェクトのディレクトリのときだけ書く条件で更新する

### ターミナルの画面

この節と「ターミナルの持ち方」の共有・再接続・ツリー表示は、Space g・ツリー・`:new terminal` / `:vnew terminal` から開く通常のターミナルに適用する。

分割ウィンドウの主のウィンドウ「ターミナル」である (UI_SKETCH.html の `pc-terminal` と `pc-windows--terminal`)。見出しは「ターミナル  <プロジェクト> / <プロジェクトのディレクトリ | worktree: 名前>」とし、ホームのディレクトリで開いたときは「ターミナル  ホームのディレクトリ」とする。入力のモードのあいだは、見出しの右に「<今のキー> Normal へ」(既定は「Ctrl+] Normal へ」) を出す。入力のモードでは `:h` も Space もプログラムへ送るので、Normal へ戻るキーをアプリの中で調べられないためである。

**開く場所** (BR-060):

| 開いたところ | 作業ディレクトリ | ストックの送り先 |
| --- | --- | --- |
| 会話 (Space g) | その会話の作業ディレクトリ | その会話 |
| プロジェクトの画面 (Space g) | プロジェクトのディレクトリ | 前に同じ場所で開いたときの送り先。初めてなら無し |
| そのほかの画面 (一覧、設定、ヘルプなど) (Space g) | ホームのディレクトリ (画面のサーバーを動かす OS ユーザーのホーム) | 無し |
| ターミナルの画面 (`:new terminal` / `:vnew terminal`) | そのターミナルの作業ディレクトリ | そのターミナルの送り先 (会話があれば) |
| 左のツリーのターミナルの行 (Enter) | その行のターミナルの作業ディレクトリ (「左のツリーから開く・終える」) | 前に同じ場所で開いたときの送り先。変えない |

- 同じ作業ディレクトリで動いているターミナルがあれば、新しく作らずにそれを開く。ターミナルは作業ディレクトリごとに 1 つとする。`:new terminal` / `:vnew terminal` では、そのターミナルの画面が既に別の分割ウィンドウに開いていれば新しい分割を作らず、その分割ウィンドウへフォーカスを移す。操作中の分割ウィンドウに開いていれば何もしない (`features/window-manager.md`「新しい分割ウィンドウでターミナルを開く」)
- 同じパスに作り直したディレクトリには、新しいターミナルを開く。パスの表記が異なっても同じディレクトリを指すときは、同じターミナルを開く
- 別の会話から同じ場所のターミナルを開いたときは、送り先をその会話に替える
- ホームのディレクトリのターミナルには、ストックの送り先が無い。Space q / Space c では、送り先が無いときのエラーのメッセージを出す (「モード」)
- ホームのディレクトリが登録したプロジェクトのディレクトリと同じでも、ターミナルは作業ディレクトリごとに 1 つである。そのターミナルをツリーのどの見出しの下に出すかは、新しいシェルを開いた画面で決める
- シェルは環境変数 `SHELL` (無ければ `/bin/zsh`) で指定したものをログインシェルとして起動する。画面のサーバーの環境変数から `MANTRA_` で始まるもの、`OLLAMA_API_KEY`、`FIREWORKS_API_KEY` を除き、`TERM=xterm-256color` を設定する

決定: 会話もプロジェクトも決まらない画面では、ホームのディレクトリでターミナルを開く。
理由: プロジェクトに関係の無いコマンド (別のリポジトリの操作や、マシンの状態の確認) も、アプリから離れずに実行したいためである。ホームのディレクトリは、ふつうの端末を開いたときと同じ場所である。
採らなかった案: 最後に開いたプロジェクトのディレクトリで開く (どのプロジェクトで開いたかが画面から分からない)。開く場所を毎回たずねる (Space g の 1 回の操作で開けなくなる)。

**配色**:

ターミナルの画面は、その分割ウィンドウの主のウィンドウの枠の内側全体 (見出し、端末の表示とその余白、案内の行) を、次の暗い配色に固定する。アプリのほかの部分 (ほかの分割ウィンドウ、左のツリー、右のウィンドウ、ステータス行、コマンドの行、Space の候補、メッセージ) は、`features/buffer-ui.md`「見た目の決まり」の明るい配色のままにする。

| 用途 | 色 | 明るい配色で同じ用途の色 |
| --- | --- | --- |
| 地 (見出し、端末、案内の行) | #16181d | surface #ffffff、ground #f4f5f7 |
| 一段明るい地 (ボタンにマウスを乗せたとき) | #23272f | raised #eceef2 |
| 区切りの線 (案内の行の上の線) | #2c313a | line #e1e4ea |
| 文字 (端末の文字、入力のモードのカーソル、操作中の見出し) | #e1e4ea | ink #1a1d24 |
| 弱い文字 (操作中でない見出し、見出しの右の「Ctrl+] Normal へ」、案内の行の文) | #9aa1ae | muted #646c7c |
| 強調 (操作中の見出しの点、Normal モードのカーソルのブロック、「再読み込み」のボタン) | #8b93ff。ブロックとボタンの上の文字は地の #16181d | accent #4753d6 |
| 選択の地 (端末の選択、検索の一致) | #3b4282 | sel #dde1ff |

- 端末の 16 色 (ANSI の色) は、xterm.js の既定の色をそのまま使う。既定の色は暗い地で読めるように作られているためである
- 検索の一致は、選択の地の色を、下の文字が透けて見える重ね方 (明るくする合成) で端末に重ねる。明るい配色の重ね方 (暗くする合成) のままでは、暗い地の上で一致が見えないためである
- アプリは、ブラウザや OS の明暗の設定を見ない。ターミナルの画面はいつも暗く、ほかの画面はいつも明るい
- 主の領域の下に出る、サーバーにつながらないときの行 (DESIGN.md「アプリシェル」) は、ターミナルの画面の下でも明るい配色のままにする。アプリシェルの部品で、ターミナルの画面の外にあるためである

決定: ターミナルの画面だけを暗い配色に固定し、アプリ全体の明暗は切り替えない。
理由: 白い地では、端末のプログラムが出す 16 色の多く (黄・水色・白) が読みにくい。端末の色は暗い地で読めるように作られている。アプリ全体を暗くすると、ほかの画面の色をすべて決め直す必要がある。
採らなかった案: 端末の表示だけを暗くし、見出しと案内の行は明るく残す (主のウィンドウの中で地の色が 2 つに割れる)。アプリ全体に暗い配色を設けて切り替えられるようにする (全画面の色の決め直しが要り、この要望の範囲を超える)。

**モード**:

| モード | キーの行き先 | 表示 |
| --- | --- | --- |
| 入力 (ステータス行は TERMINAL) | すべてのキーを中のプログラムへ送る。例外は 2 つある。Ctrl+] (既定。`:tmap` で変えられる。`features/buffer-ui.md`「キーの割り当て」) は Normal モードへ移る。Cmd を押したキーはブラウザに渡す。Ctrl+[ は Esc (`\x1b`) としてプログラムへ送る | xterm.js の端末 |
| Normal | Vim の移動・検索・選択と、Space q / Space c / Space g などのアプリのキー (`features/buffer-ui.md`「ターミナルの Normal モード」)。プログラムへは送らない | 入力のモードと同じ xterm.js の端末に、Normal モードのカーソルのブロックを重ねる |

- 端末の表示の下に、1 行の案内の行を置く。出すのは、シェルが終わったとき、ターミナルが終わっていたとき (画面のサーバーの入れ替え)、つながらないときの 3 つで、出すときはモードを Normal にする。つながらないときは「ターミナルにつながりません」と「再読み込み」のボタンを出し、Normal モードの Enter かボタンのクリックでつなぎ直す。案内の行にはカーソルを置かない
- Normal モードへ移っても、表示は替えない。色も折り返しも入力のモードのまま残し、Normal モードのカーソルを端末のカーソルの位置 (例: プロンプトの次の文字) に置く
- 出力のある最後の行は、端末のカーソルの行か、それより下で文字のある最後の行とする。`G` はこの行へ移る
- Normal モードのあいだに届いた出力も、そのまま端末に書く。表示のスクロールは xterm.js に任せ、表示が末尾にあれば末尾へ動く。選択していないときに限り、カーソルが出力のある最後の行にあれば、カーソルを新しい最後の行へ移す (`features/conversation.md`「表示の追従と読み込み」のカーソルの決まりと同じ)。ほかのときは、カーソルを同じ文字に残す。カーソルが表示の外へ出ても表示は戻さず、次の移動のキーでカーソルが見える位置へスクロールする
- スクロールバックの上限を超えて古い行が消えると、カーソルと選択の始まりは同じ文字に付いて行く。消えた行の数は、カーソルと選択の始まりの行に置いた xterm.js の印 (`registerMarker`) の行の変化で知る。公開の API に、古い行が消えたことの通知は無いためである。カーソルの行が消えたら (印が破棄されたら)、残る最初の行へ移る。選択の始まりの行が消えたら、選択を抜ける。代替バッファには古い行が消えることが無いので、印を使わない
- つなぎ直して画面のサーバーから端末の状態を受け取り直すと、選択を抜け、カーソルを端末のカーソルの位置へ移す
- Normal モードに移るときは、端末からフォーカスを外してアプリのキーの受け口へ移し、xterm.js の `disableStdin` を有効にする。キー、マウスの報告、代替バッファでホイールを変えた矢印のキーは、どれもプログラムへ送られない。xterm.js が入力を受けたときに選択を消すことと、表示を末尾へ送ること (`scrollOnUserInput`) も起きない。入力のモードに戻すと `disableStdin` を外し、端末にフォーカスを戻す
- プログラムがマウスの報告を使っているあいだは、クリックとドラッグでカーソルを置けず、選べない。Option を押したドラッグでは選べ、`v` の選択として扱う。そのため Normal モードのあいだだけ xterm.js の `macOptionClickForcesSelection` を有効にし、入力のモードでは Option を押したクリックをプログラムへ渡すよう無効に戻す
- Normal モードのあいだは、xterm.js 自身のカーソルを隠す。端末はフォーカスを持たないので、`cursorInactiveStyle` を `none` にすれば消える。入力のモードに戻すと元に戻す
- Normal モードで i を押すと、選択を抜けて入力のモードに戻り、端末の末尾を表示する
- 箇所を選んで Space q / Space c を押すと、選んだ出力の文を引用にしてストックに入れる。選ばずに押すと、カーソルのある出力の 1 行 (折り返された行のまとまり全体) を引用にする。引用の文は、アプリが端末の行から作る。折り返された行は空白を削らずにつなぎ、全角の文字の折り返しで足された詰め物を除き、つないだ行の末尾の空白だけを削る。引用の種類は `terminal` で、文だけを持ち、出力の位置は持たない。形は `features/stock-thread.md`「引用の持ち方」に従う。送り先が無いときは、エラーのメッセージ「送り先の会話がありません。会話を開いてから押してください」を出す

#### 左のツリーから開く・終える

プロジェクトを畳んでもシェルは動き続ける。ターミナルに戻るときや終了するときは、プロジェクトを展開して対象を選ぶ (UC-013 D)。ホームのターミナルの位置と絞り込みは `features/inbox.md`「左のツリー」に従う。

| 操作 | 画面に起きること |
| --- | --- |
| ターミナルで Enter、またはクリック | 操作中の分割ウィンドウでそのターミナルの続きの出力を読む。ほかのタブや端末からも開ける。Space g と同じ API にプロジェクトと worktree を渡す。会話は渡さず、ストックの送り先を保つ |
| ターミナルの行で dd | y / n の確認「ターミナル: <名前> を終了しますか? 動いているコマンドも止まります」を出す。分割ウィンドウの画面は変えない |
| 確認で y、終了できた | シェルとそのターミナルで動くジョブを止める (worktree を消すときと同じ止め方)。メッセージ「ターミナル: <名前> を終了しました」を出し、ツリーを読み直してその行を外す |
| 確認で y、もう無い (404) | 応答の `message` (「ターミナルがありません」) をエラーのメッセージに出し、ツリーを読み直す |
| 確認で y、終了を確かめられない (500) | 応答の `message` (「端末の終了を確認できませんでした。」) をエラーのメッセージに出す。ツリーは読み直さず、行を残す |
| 確認で n | 何もしない |

- 行の `<名前>` は、プロジェクトのディレクトリなら `main`、worktree ならその worktree の名前とする。ホームのディレクトリなら `~` とする
- ホームのディレクトリのターミナルの行で Enter を押すと、ターミナルを開く API にプロジェクトも worktree も渡さずに開く
- 解除したプロジェクトはツリーに出ないので、そのターミナルの行も出ない。解除してもターミナルは終わらない (`features/project-settings.md`「解除」)。そのターミナルは、開いていたタブで exit して終える。タブを閉じていれば、同じパスで登録し直すとツリーに戻り、`dd` で終えられる
- 終了したターミナルの画面を開いているタブには、シェルが終わったときと同じ案内の行が出る (下の「画面を閉じたとき」)。i で同じ場所に新しいシェルを開ける
- Enter を押したときに、そのターミナルがすでに終わっていたら、ターミナルを開く API は同じ場所に新しいシェルを開く。行はツリーを読み直すまで残るためである。作業ディレクトリが無くなっていれば、API の `message` をエラーのメッセージに出し、ツリーを読み直す

決定: ツリーには動いているターミナルだけを出し、シェルが終わった行は外す。
理由: ツリーはいま戻る先を探す場所である。終わったターミナルの最後の出力は、そのターミナルを開いていたタブで読める (「画面を閉じたとき」)。
採らなかった案: 終わったターミナルも記号を変えて残す (行が溜まり、終えるための操作が別に要る)。

#### 画面を閉じたとき

画面を閉じるか別の画面へ移ると、WebSocket だけを閉じる (UC-013 C)。プログラムは動き続け、出力は画面のサーバーが受け取り続ける。

- 開き直すと、画面のサーバーが保持する端末の状態 (スクロールバック 10,000 行と画面) を最初に送り、続けて新しい出力を送る
- ブラウザのタブは、開いていたターミナルの id を覚える (方針 P3)。再読み込みしても同じターミナルにつなぐ。ほかのタブからターミナルの URL を開くなど、タブに記録が無いときは `GET /api/terminals/:id` でターミナルの情報を読み、記録を作って画面を開く。ターミナルが無ければ「開いた対象が見つかりません。一覧から選び直してください。」と「一覧へ戻る」を出す
- `GET /api/terminals/:id` から作る記録は、`opened` の `reused` を真、`input` の `cols` と `rows` を 120 と 40 にする。作った記録は `remember` と同じ規則 (プロジェクトのターミナルは表示先のワークスペースごと、ホームのターミナルは共通の鍵) でタブの sessionStorage に保存してから画面を開く。保存した記録は、再読み込み・戻る・Ctrl+o・見出しのプロジェクト名・画面のサーバー再起動後の案内にも使う
- シェルが終わると、そのターミナルに残るジョブを止めてから、案内の行に「[終了しました (コード 0)]」を出す。i を押すと、同じ場所で新しいシェルを開く
- worktree の削除や画面のサーバーの終了では、シェルとそのターミナルで動く前景・バックグラウンドジョブを終了する
- 画面のサーバーを入れ替えると、ターミナルのプログラムは終わる。つなぎ直したときに id が無ければ、案内の行に「ターミナルは終了しています (画面のサーバーが再起動しました)。i で新しく開きます」を出す。AI を止めないこと (BR-069) は、ターミナルには当てはめない

### ターミナルの持ち方

ターミナルは、データベースに記録せず、画面のサーバーのプロセスの中に持つ。プロセスが終わればプログラムも終わるので、記録しても開き直せないためである。

| 持つもの | 中身 |
| --- | --- |
| id | ULID |
| プロジェクト、worktree、作業ディレクトリ、送り先の会話 | 開いたときに決めたもの。プロジェクトと worktree は、ツリーでどの見出しの下に、どの名前で出すかに使う。ホームのディレクトリで開いたものは、プロジェクトも worktree も持たない |
| 開いた順 | 新しいシェルを開くたびに増える番号。ツリーの並びに使う |
| 擬似端末 | `node-pty` で開く。監視役のプロセスが端末のセッションを持ち、シェルの終了後もジョブを止めるまで動く |
| 端末の状態 | `@xterm/headless` の端末。擬似端末の出力をすべて流し込み、つなぎ直したときに `@xterm/addon-serialize` で書き出して送る。スクロールバックは 10,000 行 |
| つないでいる WebSocket | 0 個以上 |
| 終わったときのコードとシグナル | 終わるまでは無し |

- 通常のターミナルとコマンド行の `:!` と `:r!` の実行は合わせて 20 個まで動かせる。超えると開けず、「ターミナルが 20 個動いています。使わないターミナルを、左のツリーの dd か exit で終えてください」を返す
- 終わったターミナルは、同じ作業ディレクトリで新しく開くまで残し、最後の出力を読めるようにする。20 個の数には入れない
- 新しいシェルを開いたときと、シェルが終わったとき (exit、ツリーの dd、worktree の削除) は、配信の `inbox` に `changed` を出し、`project_ids` にそのターミナルのプロジェクトを入れる。ツリーが読み直して、行を足すか外すためである (`features/runtime.md`「配信」)。ホームのディレクトリのターミナルでは `project_ids` を空にする。ツリーは `project_ids` に関係なく読み直すためである。動いているターミナルをそのまま開いたときと、画面のサーバーの終了では出さない

## API

共通のエラー応答と接続範囲は DESIGN.md「横断規約 > エラー応答」「横断規約 > 接続範囲」参照。この機能だけのコードとして、`worktree_failed` (500。worktree の名前と場所を予約するための git の操作に失敗した) を使う。`features/conversation.md` の会話を始める操作も、同じコードと状態コードを使う。

ブラウザが `Origin` を送るとき、ターミナルを開く API、終える API と WebSocket はアプリのオリジンからの接続を受け付ける。異なる場合は 401 `unauthorized` を返す。

### GET `/api/projects/:id/worktrees`

`git worktree list --porcelain` の結果を `worktrees` の記録と合わせて返す。git が知っていて記録に無い worktree (アプリの外で作ったもの) は、`origin = user` で記録に足してから返す。

```json
{
  "worktrees": [
    {
      "id": null, "name": "main", "path": "/Users/me/src/shop-api", "branch": "main", "origin": "main",
      "conversations": [{ "id": "01J...", "title": "予約 API の壁打ち", "runState": "idle" }],
      "uncommittedCount": 0, "uncommittedSample": [], "unpushedCount": 0, "locked": null, "missing": false, "terminalId": "01J..."
    },
    {
      "id": "01J...", "name": "try-cache", "path": "/Users/me/src/shop-api/.claude/worktrees/try-cache", "branch": "try-cache", "origin": "user",
      "conversations": [],
      "uncommittedCount": 3, "uncommittedSample": ["src/a.ts", "src/b.ts", "README.md"], "unpushedCount": 0, "locked": null, "missing": false, "terminalId": null
    }
  ]
}
```

- `origin` は `main` / `user` とする
- `branch` は、HEAD がブランチを指していなければ `null` とする
- `uncommittedSample` は、未コミットの変更のパスを先頭から 5 件まで返す
- `conversations` は、終了していない会話のうち、作業ディレクトリがその worktree のものを並べる
- プロジェクトが無いか解除されていれば 404 `not_found`

### POST `/api/terminals`

- リクエスト: `{ "projectId": "01J..." | null, "worktreeId": "01J..." | null, "conversationId": "01J..." | null, "cols": 120, "rows": 40 }`。作業ディレクトリは、`worktreeId`、`conversationId`、プロジェクトの順で決める。(「開く場所」の表)
- `projectId` が `null` のときは、ホームのディレクトリで開く。このとき `worktreeId` と `conversationId` も `null` でなければならない。応答の `label` は「ホームのディレクトリ」、`conversationId` は `null` である
- 応答: 201 (新しく開いた) か 200 (動いているものを開いた) で `{ "id": "01J...", "cwd": "/Users/...", "label": "worktree: try-2", "conversationId": "01J..." | null, "reused": true }`
- 400 `invalid_input`: `cols` が 2〜500、`rows` が 1〜200 の外 / `projectId` が `null` なのに `worktreeId` か `conversationId` がある
- 404 `not_found`: プロジェクト、worktree、会話のどれかが無い / worktree のフォルダが無い / ホームのディレクトリが無い
- 409 `conflict`: 動いているターミナルが 20 個ある

### GET `/api/terminals/:id`

ターミナルの画面を開くのに要る情報を返す。タブにターミナルの記録が無いときに画面が呼ぶ。

- 200: `{ "id": "01J...", "projectId": "01J..." | null, "worktreeId": "01J..." | null, "cwd": "/Users/...", "label": "worktree: try-2", "conversationId": "01J..." | null, "projectName": "shop-api" | null }`
- `projectId`、`worktreeId` は開いたときの場所。ホームのディレクトリで開いたターミナルはどちらも `null` で、`projectName` も `null`
- `cwd` は開いたときの作業ディレクトリで、開く API が返す解決済みのパスと同じ、`label` は開く API が返すラベル、`conversationId` はそのターミナルの送り先の会話で、無ければ `null`
- `projectName` はプロジェクトが登録中のときだけ名前を返す。解除済みか、ホームのターミナルなら `null`
- 404 `not_found`: ターミナルの ID が無い。`message` は「ターミナルがありません」
- 401 `unauthorized`: オリジンの照合に通らない。`message` は「アプリを開いた画面から接続してください。」
- 終了して出力を保持している ID にも 200 を返す。シェルの起動や端末への接続は行わない

### HEAD `/api/terminals/:id`

WebSocket の接続に失敗したとき、画面はこの API で ID の有無を確かめる。ブラウザの WebSocket API からは、接続を拒んだときの HTTP 状態を取得できないためである。

- `204`: 稼働中か、終了して出力を保持している ID
- `404`: ターミナルの ID が無い
- `401`: オリジンの照合に通らない

レスポンスに本文は無い。サーバーは照合結果をキャッシュさせず、シェルの起動や端末への接続も行わない。

### DELETE `/api/terminals/:id`

ターミナルを終える。呼ぶのは、左のツリーのターミナルの行の `dd` である (「左のツリーから開く・終える」)。

- 応答: 204。本文は無い。シェルとそのターミナルで動くジョブが止まり、つないでいる画面に `exit` のフレームを送り終えてから返す。止め方は worktree を消すときと同じである
- すでに終わっていて、出力を保持している ID にも 204 を返す。確認のあいだにシェルが終わったときと、2 つのタブから続けて終えたときに、エラーを出さないためである
- 終えたあとの配信は「ターミナルの持ち方」に従う
- 404 `not_found`: ID が無い (画面のサーバーが入れ替わった)。`message` は「ターミナルがありません」
- 500 `internal`: シェルとジョブが止まったことを、worktree を消すときと同じ待ち時間のうちに確かめられない。`message` は「端末の終了を確認できませんでした。」
- 401 `unauthorized`: オリジンの照合に通らない

### WebSocket `/ws/terminals/:id`

HTTP と同じ接続範囲を適用する。オリジンの照合に通らなければ upgrade を 401 で断る。id のターミナルが無ければ upgrade を 404 で断る。

フレームはテキストの JSON とする。

| 向き | 形 | 意味 |
| --- | --- | --- |
| 画面 → サーバー | `{ "type": "input", "data": "ls -la\r" }` | キーの入力と貼り付け。`data` は 64 KiB まで。超える貼り付けは画面が分けて送る |
| 画面 → サーバー | `{ "type": "resize", "cols": 120, "rows": 40 }` | 端末の大きさ。最後に届いた大きさを擬似端末に当てる |
| サーバー → 画面 | `{ "type": "snapshot", "data": "<書き出した端末の状態>", "cols": 120, "rows": 40 }` | つないだ直後に 1 回だけ送る |
| サーバー → 画面 | `{ "type": "output", "data": "..." }` | 擬似端末の出力 |
| サーバー → 画面 | `{ "type": "exit", "code": 0, "signal": null }` | プログラムが終わった |
| サーバー → 画面 | `{ "type": "error", "message": "..." }` | 受け付けなかったフレーム (64 KiB を超える入力、形の誤り) |

- 同じターミナルに複数の画面がつながってもよい。出力はすべての画面に送り、どの画面の入力も受け付ける
- 終わったターミナルにつなぐと、`snapshot` と `exit` を続けて送る
- 入力と出力は、ログに出さない (DESIGN.md「横断規約 > ログ」の、会話の本文とファイルの中身と同じ扱い)

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| 名前の規則と既定の名前 | ドメイン | `src/server/modules/workspace/domain/worktree-rules.ts` | 足す |
| ブランチを消すかの判定 (「ブランチを消す」の表の 1〜7)。材料を受け取り、消すか残すかと理由の文を返す | 共有 (純粋な関数) | `src/shared/workspace/worktree-safety.ts` | 足す |
| ブランチを消す手順 (材料を git の口で集めて上の判定に渡し、リモートとローカルのブランチを消す)。画面のサーバーの削除が git の口を渡して呼ぶ | 共有 | `src/shared/workspace/worktree-branch.ts` | 足す |
| worktree を消したあとにブランチを消す。応答に `keptBranch` を入れる | ユースケース | `src/server/modules/workspace/usecase/remove-worktree.ts` | 足す |
| マージが済んだときの片付け (依頼の行を読み、承認の行の `worktree_id` の worktree を対象にし、会話と承認の状態を確かめ、worktree を消し、依頼の列を空にする) → conversation_merge_approvals, worktrees, conversations | ユースケース | `src/server/modules/workspace/usecase/merge-cleanup.ts` | 作る |
| マージが済んだときの片付けの判定と処理のテスト (排他を待つ、依頼を残す `unknown`、起動時とつなぎ直しの処理を含む) | テスト | `src/server/modules/workspace/usecase/merge-cleanup.test.ts` | 作る |
| マージが済んだときの片付けを、完了・取り下げの操作と同じく会話ごとの直列処理で呼ぶ。知らせ `merge_completed` を受けたとき、ランナーとつなぎ直したとき、起動したときに呼ぶ。処理の終わりに、移した会話へ `conversation_parts` (`workspace`) を配り、`inbox` の `changed` を送る | 組み立て | `src/server/runtime.ts`、`src/server/modules/conversation/adapter/lifecycle-dependencies.ts` | 足す |
| 片付けの依頼の行を読む口 (`cleanup_requested_at` が入っている会話の id) と、処理が終わった会話の列を空にする口を足す。一覧の会話に工程と承認の `merged_at` を足す → conversation_merge_approvals, conversations | ドメイン (Port)、インフラ (Repository) | `src/server/modules/workspace/domain/worktree-ports.ts`、`src/server/modules/workspace/adapter/worktree-repository.ts` | 足す |
| worktree の削除に、マージが済んだときの片付けの指定を足す。会話が取り下げているか、工程が完了でないか、承認に `merged_at` が無いときは何もしない。設計完了の工程の会話とそのスレッドは共有に数えず、移した会話の id を結果に入れる | ユースケース | `src/server/modules/workspace/usecase/remove-worktree.ts`、`src/server/modules/workspace/usecase/remove-closed-worktree.ts` | 足す |
| 片付けの依頼の列 (`conversation_merge_approvals.cleanup_requested_at`) と、ランナーがマージの記録と同じトランザクションで列に入れること、知らせ `merge_completed` を出すこと → conversation_merge_approvals | インフラ、共有、ユースケース | `src/shared/db/schema.ts`、`src/shared/ipc.ts`、`src/runner/modules/conversation/adapter/merge-approval-store.ts`、`src/runner/modules/conversation/adapter/pr-merge-store.ts`、`src/runner/modules/conversation/usecase/merge-approval.ts`、`src/runner/modules/conversation/usecase/pr-merge.ts` | 足す |
| 片付けの依頼の列を足す移行 | インフラ | `src/shared/db/migrations/0060_merge_cleanup.sql` | 作る |
| git の Port に、origin があるかを読む口、リモートのブランチの先端を読む口 (`git ls-remote --heads origin`)、先端を条件にリモートのブランチを消す口 (`git push --force-with-lease` の `--delete`)、既定ブランチに入っていないコミットを数える口 (「ブランチを消す」の 4) を足す | ドメイン (Port)、インフラ | `src/server/modules/workspace/domain/worktree-ports.ts`、`src/shared/workspace/git-cli.ts`、`src/test/fake-git.ts` | 足す |
| 消した worktree の会話に `removed_worktree_id` を入れる → conversations | インフラ (Repository) | `src/server/modules/workspace/adapter/worktree-repository.ts` | 足す |
| worktree を作業ディレクトリにしている会話に結びついた、`state` が `merged` の PR の `head_commit` を読む (一覧と削除が使う) → conversations, conversation_pull_requests | インフラ (Repository) | `src/server/modules/workspace/adapter/worktree-repository.ts` | 足す |
| 会話の `removed_worktree_id` の列。マイグレーションの SQL は drizzle-kit で作る → conversations | インフラ | `src/shared/db/schema.ts` | 足す |
| 作り直すかの判定と、作り直すブランチの名前 (`-<k>`) を決める (「消した worktree を作り直す」)。入出力を持たない関数 | ドメイン | `src/runner/modules/conversation/domain/restore-worktree.ts` | 作る |
| 指示を届ける前に worktree を作り直し、会話を戻す (手順 1〜6) | ユースケース | `src/runner/modules/conversation/usecase/restore-worktree.ts` | 作る |
| 配達の前に、上のユースケースを呼ぶ (`deliver` の中で、プロジェクトの登録を確かめたあと、作業場所を確かめる前) | ユースケース | `src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| 作り直した worktree の行の追加と、会話をまとめて戻す更新 → worktrees、conversations | ドメイン (Port)、インフラ (Repository) | `src/runner/modules/conversation/domain/conversation-store.ts`、`src/runner/modules/conversation/adapter/sqlite-conversation-store.ts` | 足す |
| 作り直しには、ランナーがすでに持つ worktree の git の口 (`createWorktreeGit` の `list`・`exists`・`branchExists`・`exclude`・`fetch`・`add`) を使う。リモートのブランチの有無を読む口と、取得を打ち切る指定を足す。5 秒の上限はユースケースが渡す | インフラ | `src/server/modules/workspace/domain/worktree-ports.ts`、`src/shared/workspace/git-cli.ts`、`src/runner/app.ts` | 足す |
| git の偽物に、ブランチの先端で未 push を数える口、先端を条件にブランチを消す口、既定ブランチに入っていないコミットを数える口、origin があるかを読む口、リモートのブランチの先端を読む口、先端を条件にリモートのブランチを消す口を足す | テストの土台 | `src/test/fake-git.ts` | 足す |
| 印のある会話からスレッドを分岐する前に、元の会話の 1 列の処理で作り直す。作り直せなければ、元の会話の `removed_worktree_id` をスレッドの行に写す | ユースケース | `src/runner/modules/conversation/usecase/fork.ts`、`src/runner/modules/stock/usecase/send-stock.ts`、`src/runner/modules/stock/usecase/start-stock-thread.ts`、`src/runner/modules/conversation/usecase/start.ts` | 足す |
| 消してよいかの判定 (「消す」の表の 1〜5 と未 push の数え方) | 共有 (純粋な関数) | `src/shared/workspace/worktree-safety.ts` | 足す |
| 一覧 → worktrees, conversations, conversation_pull_requests | ユースケース | `src/server/modules/workspace/usecase/list-worktrees.ts` | 足す |
| 作る → worktrees | ユースケース | `src/server/modules/workspace/usecase/create-worktree.ts` | 足す |
| 消す → worktrees, conversations, conversation_pull_requests。消し終えたあとの `inbox` の `changed` | ユースケース | `src/server/modules/workspace/usecase/remove-worktree.ts` | 足す |
| git の実行 (`worktree list / add / remove / prune`、`status`、`rev-list`、`cherry`、`merge-tree`、`fetch`、現在の HEAD と参照のロック、`remote`、`ls-remote --heads`、`push --force-with-lease` の `--delete`)。未 push の数え方 (「消す」の 1〜4) と、既定ブランチに入っていないコミットの数え方 (「ブランチを消す」の 4)。merge 済みの PR の `head_commit` とマージ承認済みのコミットを受け取り、手元にあるものを除く材料に足す | インフラ (git の Port) | `src/shared/workspace/git-cli.ts` | 足す |
| 利用者の merge driver・属性・merge の設定を使わない `merge-tree` (未 push の数え方が使う) | インフラ | `src/shared/workspace/isolated-merge-tree.ts` | 足す |
| 消し終えたことを `inbox` に知らせる口 (`src/server/ws-hub.ts` の `inbox`) を、組み立てで渡す | 組み立て | `src/server/modules/workspace/domain/worktree-ports.ts`、`src/server/modules/workspace/adapter/worktree-dependencies.ts`、`src/server/main.ts`、`src/server/dev.ts` | 足す |
| 画面のサーバーの worktree 削除の途中経過と、Git の管理ディレクトリの識別情報 | インフラ | `src/server/modules/workspace/adapter/worktree-removal-storage.ts` | 足す |
| ターミナルを開く、作業ディレクトリと送り先を決める、数の上限 | ユースケース | `src/server/modules/workspace/usecase/open-terminal.ts` | 足す |
| プロジェクトを渡さずに開くときの作業ディレクトリ (ホームのディレクトリ。組み立てで渡し、テストでは差し替える) と、その `label`・名前 | インフラ | `src/server/modules/workspace/adapter/terminal-location.ts` | 足す |
| `GET /api/projects` の `homeTerminals` (プロジェクトを持たない動いているターミナル) | ユースケース、共有 | `src/server/modules/inbox/usecase/build-tree.ts`、`src/shared/inbox/schema.ts` | 足す |
| ツリーの `ホーム` の見出しとその下のターミナルの行 (Enter と `dd`) | UI | `src/front/components/tree.tsx` | 足す |
| プロジェクトを展開してターミナルを開く操作と終了の確認 | テスト | `src/front/components/tree.test.tsx`、`e2e/worktree-terminal.spec.ts` | 足す |
| ターミナルの持ち方 (擬似端末と端末の状態) | インフラ (擬似端末の Port) | `src/server/modules/workspace/adapter/pty-session.ts` | 足す |
| ターミナルの Port に、ID で終える口 (終わっていれば何もしない。ID が無ければ無いと返す) と、動いているターミナルの一覧 (ID、プロジェクト、worktree、名前、開いた順) を読む口を足す | ドメイン (Port) | `src/server/modules/workspace/domain/terminal-ports.ts` | 足す |
| 擬似端末の持ち方に、プロジェクト・worktree・名前・開いた順を持たせ、ID で終える口と一覧を読む口を作る。新しいシェルを開いたときとシェルが終わったときに、組み立てで渡された口へプロジェクトを知らせる | インフラ (擬似端末の Port) | `src/server/modules/workspace/adapter/pty-session.ts` | 足す |
| ターミナルの開閉の知らせを `inbox` の `changed` (`project_ids` 付き) にする口を擬似端末の持ち方に渡し、動いているターミナルの一覧を読む口を一覧のモジュールに渡す | 組み立て | `src/server/runtime.ts`、`src/server/app.ts` | 足す |
| `DELETE /api/terminals/:id` のハンドラ (オリジンの照合、終える口の呼び出し) | API ハンドラ | `src/server/modules/workspace/adapter/worktree-routes.ts` | 足す |
| 画面からターミナルを終える API を呼ぶ口 | UI | `src/front/lib/worktree-api.ts` | 足す |
| ターミナルの情報を返す口 (ID で、プロジェクト・worktree・作業ディレクトリ・ラベル・送り先の会話を読む) をターミナルの Port に足す | ドメイン (Port) | `src/server/modules/workspace/domain/terminal-ports.ts` | 足す |
| 擬似端末の持ち方に作業ディレクトリとラベルを持たせ、ID で情報を返す口を作る。プロジェクトの名前を DB から読む口を組み立てに足す | インフラ・組み立て | `src/server/modules/workspace/adapter/pty-session.ts`、`src/server/modules/workspace/adapter/worktree-dependencies.ts` | 足す |
| `GET /api/terminals/:id` のハンドラ (オリジンの照合、情報の読み出し) | API ハンドラ | `src/server/modules/workspace/adapter/worktree-routes.ts` | 足す |
| ターミナルの情報の型とスキーマ | 共有 | `src/shared/api/terminal.ts` | 足す |
| ターミナルの情報を読む口と、タブに記録が無いときに情報から記録を作って画面を開くこと | UI | `src/front/lib/worktree-api.ts`、`src/front/lib/worktree-workspace.tsx` | 足す |
| ターミナルの画面の暗い配色。`index.css` に、色の変数 (`--color-*`) を「配色」の値に上書きする class を足す。`terminal-page.tsx` は、画面の `Frame` を包む要素にその class と地の色を付ける。`Frame` は変えずに、見出し・案内の行・Normal モードのカーソルのブロックと検索の一致がその値で描かれる。検索の一致の重ね方を明るくする合成にする | UI | `src/front/index.css`、`src/front/pages/terminal/terminal-page.tsx` | 足す |
| xterm.js のテーマを暗い配色にする (地・文字・カーソル・選択の地) | UI | `src/front/pages/terminal/terminal-surface.ts` | 足す |
| ツリーのターミナルの行から、Space g と同じ口でターミナルを開く (プロジェクトと worktree を渡し、会話は渡さない) | UI | `src/front/lib/worktree-workspace.tsx` | 足す |
| `/ws/terminals/:id` の upgrade とフレームの処理 | API ハンドラ | `src/server/modules/workspace/adapter/terminal-ws.ts` | 足す |
| API ハンドラ (worktree の一覧とターミナルの作成・照会) | API ハンドラ | `src/server/modules/workspace/adapter/worktree-routes.ts` | 足す |
| 入出力とフレームの Zod のスキーマ | 共有 | `src/shared/api/worktree.ts`、`src/shared/api/terminal.ts` | 足す |
| ターミナルの画面 (xterm.js、モードの切り替え、つなぎ直し)。Normal モードでは端末の表示を残し、カーソルのブロックの要素を重ね、出力が届いたときに末尾へついて行くかを決め、Space q / Space c で選んだ文を引用にする | UI | `src/front/pages/terminal/terminal-page.tsx` | 足す |
| 端末の口 (`TerminalSurface`) に、行の文字と折り返しの印、端末のカーソルの位置、表示の先頭の行、代替バッファかどうかの読み取り、`scrollToLine`、`select`・`selectLines`・`clearSelection`・`getSelectionPosition`・`onSelectionChange`、フォーカスを外す・戻す、`disableStdin`・`cursorInactiveStyle`・`macOptionClickForcesSelection` の切り替え、セルの大きさ、大きさの変化と代替バッファの出入りと古い行が消えたことの通知を足す。端末のテーマの `selectionBackground` を「配色」の選択の地にし、`macOptionClickForcesSelection` を有効にする | UI | `src/front/pages/terminal/terminal-surface.ts`、`src/front/pages/terminal/terminal-client.ts` | 足す |
| 選んだ範囲 (文字の単位か、折り返された行のまとまりの単位) から、引用とコピーの文を端末の行で作る (折り返しのつなぎ方、全角の詰め物、末尾の空白)。入出力を持たない関数 | UI | `src/front/pages/terminal/terminal-lines.ts` | 足す |

- 共有排他の口は `src/shared/workspace/worktree-activity.ts` の `WorktreeActivity` とする。実物は `src/shared/workspace/sqlite-worktree-activity.ts` の `createWorktreeActivity` が作り、両プロセスが状態のディレクトリのパス (`features/operations.md`「データの置き場所」) を渡す。排他には状態のディレクトリの `worktree-leases/<id>.db` を使い、接続を閉じるかプロセスが終わると解除される
- 会話の作成は `SqliteConversationStore.create`、実行は `withWorkspace` で排他を保つ。状態更新の排他はトランザクションのコミットまで保つ
- `/ws/terminals/:id` の upgrade は、`/ws` と同じ `ws` の受け口に、パスで分けて足す (DESIGN.md「既知の制約」の `vp dev` の項)
- 使う列 (`worktrees` の `branch_created`、`conversations` の `removed_worktree_id`) の定義は DESIGN.md「データスキーマ」参照

## エッジケースの決定

1. **空・最小データ**: 動いているターミナルが無いプロジェクトでは、ツリーにターミナルの行を出さない。ホームのディレクトリのターミナルが動いていなければ、`ホーム` の見出しも出さない。出力が空のターミナルで Normal モードへ移ると、カーソルはプロンプトの行に置かれ、`j`・`G` で動ける先はその行だけになる
2. **上限・境界値**: 名前は 1〜60 字。ターミナルは同時に 20 個まで。スクロールバックは 10,000 行で、超えた古い行は Normal モードでも読めない。入力のフレームは 64 KiB まで。端末の大きさは 2〜500 列、1〜200 行
3. **エラー時に利用者へ見えるもの**: worktree の名前を確保できないときは、理由をエラーのメッセージに出す (`features/conversation.md`)。裏の作成に失敗したときは、会話に失敗の理由を出す (`features/worktree-preparation.md`)。消せないときは、終了したあとのメッセージで理由を伝える (`features/conversation-lifecycle.md`)。マージが済んだときの片付けで消せなかったときと、ブランチを残したときは、画面に出さず画面のサーバーのログに残す。片付けが worktree の排他を持っているあいだに開発者が入力を送ると、送信は「worktree を削除しています。完了してから、もう一度操作してください」で断られる。片付けが終わったあとに送り直すと、worktree を作り直して届ける (BR-128)。ターミナルにつながらないときは、端末の表示の下の案内の行に「ターミナルにつながりません」と「再読み込み」を出す (「ターミナルの画面」)。擬似端末は画面のサーバーと同じ OS ユーザーで動き、開発者と同じ権限を持つ。接続には「API」の接続範囲とオリジンの条件を適用する
4. **並行操作・二重実行**: 同じ名前の worktree を 2 つの端末から同時に作ると、git か `worktrees (project_id, path)` の一意の制約が後の方を断り、`conflict` を返す。同じ作業ディレクトリのターミナルを 2 か所から同時に開くと、プロジェクトの中で作業ディレクトリごとに 1 つの処理だけが作り、もう一方は同じターミナルを受け取る。ツリーの `dd` の確認のあいだにシェルが終わったときと、2 つのタブから同じターミナルを続けて終えたときは、どちらも 204 になり、終了したメッセージを出す (「DELETE `/api/terminals/:id`」)。同じ worktree が消えた元の会話とスレッドに同時に送ると、後の側は消した worktree の id の排他を 100 ms ごとに取り直し、先の側が作った worktree を使う。5 秒で取れなければ、プロジェクトのディレクトリで届けて印を残す。作り直しの途中で画面のサーバーが同じパスの worktree を消そうとしても、記録を足す前なら消す対象が無い。足したあとはランナーが新しい記録の排他を持つので、画面のサーバーの削除は排他を取れずに断られる。作り直しが記録を足したあと、add の前に止まったときは、次の作り直しが記録を消した扱いにしてから作り直す (「消した worktree を作り直す」の 1)。マージが済んだときの片付けと、完了・取り下げの操作・開発者の入力・worktree の作り直しは、worktree 単位の共有排他で 1 つずつ進む。片付けは排他を 100 ms ごとに取り直し、5 秒で打ち切る。開発者の入力は排他を取って記録し、完了の会話では同じトランザクションで依頼を空にして工程を応答に戻す。入力が先に記録されていれば、片付けは工程が完了でないのと依頼が無いことで何もしない。片付けが排他を持っているあいだに入力を送ると、送信は「worktree を削除しています。完了してから、もう一度操作してください」で断られる。片付けが終わったあとに送り直すと、worktree を作り直してから AI に届ける (「マージが済んだときの片付け」)。
5. **再表示時の整合**: ツリーのターミナルの行は、画面のサーバーがターミナルを開いた・終わったときに出す `inbox` の `changed` で読み直す (「ターミナルの持ち方」)
6. **表示の寿命**: 「[終了しました]」の案内の行は、同じ場所で新しいシェルを開くまで残す
7. **送る前のデータ**: ターミナルに打った文字は、中のプログラムが持つ
8. **状態の移り変わり**: worktree は 作った → (消す) → 消した の 2 つだけを持つ。消した worktree と同じパスに作り直すと、新しい記録の worktree になる (「消した worktree を作り直す」)。アプリが作ったブランチは、worktree を消すときに、変更が既定ブランチに入っていればローカルとリモートから消え、入っていなければ残る (「ブランチを消す」)。ターミナルは 動いている → 終わった の 2 つを持つ。終わるきっかけは、シェルの終了、ツリーの `dd`、worktree の削除 (会話を完了・取り下げ・削除したときの削除とマージが済んだときの片付けを含む)、画面のサーバーの終了である。終わったターミナルは、同じ場所で新しいシェルを開くまで最後の出力を残す。開発者が作った worktree は、使う会話を完了・取り下げ・削除したときとマージが済んだときに消えることがある (BR-059)
9. **自動で進むこと**: アプリが開発者の worktree を自動で消すのは、会話を完了・取り下げにしたとき、削除したとき、マージが済んだときである。終了したときと削除したときは `features/conversation-lifecycle.md`「終了した会話の worktree を消す」、マージが済んだときは本書「マージが済んだときの片付け」に従う。ブランチの削除と worktree の作り直しも自動で進む。作り直せなければ、次に届けるときに試し直す (「ブランチを消す」「消した worktree を作り直す」)。終わったシェルを自動で開き直さない。git の記録だけが残った worktree の片付け (`git worktree prune`) は、終了したときの削除で行う。すでにマージが済んだ会話の worktree とブランチは、アプリが後から消し直さない
10. **端末と画面をまたぐこと**: worktree の記録は、どの端末でも同じである。ターミナルは画面のサーバーに 1 つあり、どの端末からつないでも同じ出力と入力を共有する。ツリーに出すターミナルは、表示先とそのタブでの開閉や絞り込みで決まる。大きさは最後に送った画面のものになる。開いていたターミナルの id とモードは、ブラウザのタブごとに持つ。タブに記録が無いときは `GET /api/terminals/:id` で情報を読んでからつなぐ。会話の作業場所はサーバーに置き、どの端末でも同じにする
11. **並びと数え方**: ツリーのターミナルの行は、プロジェクトごとと `ホーム` の見出しの下で、新しいシェルを開いた順に並べる。worktree の一覧の API は main を先頭に、`git worktree list` の出力順で返す。未コミットの変更は `git status --porcelain` の 1 行を 1 件と数える。未 push のコミットは「消す」の節の 1〜4 で数える。ブランチを消すかの未マージのコミットは「ブランチを消す」の 4 で数える
12. **既存への波及**: ブランチを消す条件を、未 push のコミットが無いことから、既定ブランチに入っていないコミットが無いことに変え、消す先にリモートのブランチを足す。変える文言は、残したブランチの理由の文「未 push のコミットがあるため残しました」を「マージされていない変更があるため残しました」にする。この文を比べるテストと `docs/design/features/conversation-lifecycle.md` の `keptBranch` の例も合わせる。対象のテストは `src/shared/workspace/worktree-safety.test.ts`、`src/shared/workspace/worktree-branch.test.ts`、`src/server/modules/conversation/adapter/lifecycle-worktree.test.ts`、`src/front/lib/lifecycle/ending-worktree.test.ts` である。既定ブランチに入っていない変更を残したブランチは、ローカルにもリモートにも残すようになる。すでにマージが済んだ会話の worktree とブランチは、アプリが後から消し直さない。新しい列は空を許す。新しい画面のサーバーは起動時に移行 `0060_merge_cleanup.sql` を当てる。古いランナーは新しい列を書かないので、そのままでも動く。古い画面のサーバーは新しい列を読まないので、先にランナーだけを新しくしても動く。データの移行は要らない。ターミナルの画面を開くとき、タブの記録が無ければ `GET /api/terminals/:id` で読む。記録があるときの動きは変えない。`src/front/lib/worktree-workspace.tsx` の `loadScreen` で、記録が無いタブが GET を呼んで記録を作る単体テストを足し、その偽の fetch に `GET /api/terminals/:id` を足す。既存の `src/front/pages/terminal/terminal-page.test.tsx` の `loadScreen` のテストは記録を保存してから呼ぶため、GET を呼ばない。画面のサーバーだけを先に新しくしても、ランナーとデータベースは変わらない。データの移行は要らない

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-065）会話を完了にすると、未コミットの変更と未 push のコミットが無く、変更が既定ブランチに入っている worktree は、worktree とアプリが作ったブランチがローカルとリモートから消え、アプリが作っていないブランチは残る | 結合 |
| （US-065）worktree の中で別のブランチに切り替え、アプリが作ったブランチに既定ブランチに入っていない変更を残して会話を完了にすると、worktree は消え、そのブランチはローカルにもリモートにも残り、残した理由が表示される | 結合 |
| （US-065）アプリが作ったブランチのリモートの先端が手元のブランチと違うときは、会話を完了にしてもそのブランチはローカルにもリモートにも残り、残した理由が表示される | 結合 |
| （US-065）origin が無いプロジェクトで、変更が既定ブランチに入っている worktree の会話を完了にすると、worktree とアプリが作ったローカルのブランチが消える | 結合 |
| （US-065）未コミットの変更か未 push のコミットがある worktree の会話を完了にすると、あることが表示され、worktree は消されない | 結合 |
| （US-065）コミットが rebase や squash の merge で別のコミットとして既定ブランチに入った worktree は、未 push のコミットがあるとされずに会話を完了にすると消える | 結合 |
| （US-068）プロジェクトの画面で Space g を押すと、プロジェクトのディレクトリでターミナルが開く | E2E |
| （US-068）worktree でターミナルを開いてコマンドを実行すると、出力が表示される | 結合 |
| （US-065）会話を始めるときに worktree の名前を確保できないと、失敗した理由が表示される | 結合 |
| （US-068）ターミナルの入力中に `Ctrl+]` を押すと、Normal モードへ移る | 単体 |
| （US-068）ターミナルの入力中に Normal モードへ移ると、色の付いた出力のまま Vim と同じキーで読め、箇所を選んでストックできる | E2E |
| （US-068）ターミナルを開いたまま画面を閉じても、プログラムは動き続け、開き直すと続きが表示される | 結合 |
| （US-068）ターミナルの URL を新しいタブで開くと、そのターミナルの続きが表示される | 単体、結合 |
| （US-024）ターミナルの入力中に `Ctrl+[` を押すと、`Esc` としてターミナルの中のプログラムへ送られる | 単体 |
| （US-068）ターミナルを開いたまま別の画面へ移り、左のツリーでプロジェクトを展開すると、そのターミナルが並ぶ。行を選ぶとターミナルの画面に戻って続きが表示される | E2E |
| （US-068）左のツリーのターミナルの行で終了を選んで確認に答えると、シェルとその中のコマンドが止まり、その行がツリーから外れる | 結合 |
| （US-068）ターミナルのシェルを exit で終えると、そのターミナルの行が左のツリーから外れる | 結合 |
| （US-068）プロジェクトを開いていない画面でターミナルを開くと、ホームのディレクトリで開き、左のツリーの `ホーム` の見出しの下にそのターミナルが並ぶ | 単体、結合 |
| （US-068）ターミナルの画面は、見出しから案内の行まで暗い地に明るい文字で表示され、ほかの画面は明るいまま表示される | なし (分岐の無い色の指定で、壊れる確率が低い。壊れても画面を開けばすぐ分かり、ほかの画面やデータに波及しない) |

- 結合: 画面のサーバーを、本物の SQLite と、git の Port の偽物 (リモートのブランチを状態に持つ。`features/runtime.md`「git の偽物」) で動かす。worktree の一覧は API から確かめる。会話を始めるときの worktree の作成は裏で行うので、予約と作成の進み具合を API から確かめる (`features/worktree-preparation.md`)。消せない場合は、未コミットのファイルを持つものと未 push のコミットを持つもの (どちらも偽物の状態で作る) の 2 つで、応答の理由と `details` を比べる
- 結合 (削除): 会話を完了にしたときの削除で、worktree の削除後に、アプリが作ったブランチがローカルとリモートから消え、アプリが作っていないブランチ (`branch_created` が偽) が残ることを確かめる。会話を取り下げたときは、worktree は消え、アプリが作ったブランチも残り、応答の `keptBranch` に `{ name, message: "取り下げではブランチを残します" }` が入ることを確かめる。リモートのブランチは、origin があり、リモートの先端が手元のブランチの先端と同じときだけ消える。既定ブランチに入っていない変更が残るブランチと、リモートの先端が違うブランチは、ローカルにもリモートにも残る。origin が無いときはローカルのブランチだけが消える。ブランチを残したときは、完了・取り下げの API の応答の `keptBranch` の `name` と `message` を完全一致で比べる。配信の `inbox` は購読を偽物にして、消せたときだけ `changed` が `project_ids` 付きで出ることを確かめる。別のブランチや detached HEAD に切り替えていた場合は、現在の HEAD の安全性で判定する。保存してあるブランチの未 push、ロック、ほかの worktree での利用は、worktree の削除を妨げない
- 結合 (作り直し): ランナーを本物の SQLite と git の Port の偽物で動かす。元の会話とスレッドに同じ worktree の印を付け、両方に続けて送ると、worktree が 1 つだけでき、両方がそこへ戻ることを確かめる。記録だけがあってフォルダも Git の登録も無い状態から送ると、古い記録に `removed_at` が入り、新しい記録で作り直すことを確かめる。リモートにだけ同じ名前のブランチがあるときは、`-2` の付いたブランチで作ることを確かめる。印のある会話からスレッドを始めると、元の会話の worktree が作り直され、スレッドの作業ディレクトリがそのパスになることも確かめる
- 結合 (未 push の数え方): git の Port の実物 (`src/shared/workspace/git-cli.ts`) を、本物の git で作った一時のリポジトリで確かめる。HEAD のコミットを rebase して既定ブランチに入れた場合と、2 つのコミットを squash して入れた場合は、未 push の数が 0 になる。2 つのコミットを squash した後に既定ブランチが同じ行を変えた場合は 2 になる。この場合は、利用者の設定に既定ブランチの側を残す merge driver (`merge.<名前>.driver` の設定と `merge=<名前>` の属性) を置いて確かめる。入れていない場合は、入れていないコミットの数になる。2 つのコミットを squash して merge し、リモートのブランチを消し、既定ブランチが同じ行を変えた場合も、merge 済みの PR の `head_commit` に HEAD を渡せば 0 になる。この確かめに `merge=union` の属性は使わない。両方の行を残すので merge の結果が既定ブランチと同じにならず、利用者の設定を読む誤りがあっても 0 にならないためである。この呼び出しは E2E が通らないので、`features/runtime.md`「本物の git で確かめる呼び出し」の表に足す。リモートのブランチの先端を読む `ls-remote --heads`、先端を条件にリモートのブランチを消す `push --force-with-lease` の `--delete`、既定ブランチに入っていないコミットを数える `rev-list` も、本物の git で確かめ、同じ表に足す。リモートのブランチを消すと手元の追跡ブランチも消えることも確かめる
- 結合 (ターミナル): シェルの中のプロセスを止めることを確かめないテストは、擬似端末と、ターミナルのジョブを止める処理を偽物にする (`features/runtime.md`「外界を使うテスト」)。`/ws/terminals/:id` に `pwd` を送ると、偽物の擬似端末がその入力を受け、テストが流した出力が出力のフレームに出ることを確かめる。画面を閉じる行は、WebSocket を切ったあとに偽物の擬似端末から出力を流し、つなぎ直した `snapshot` にその出力があることを確かめる。GET `/api/terminals/:id` は、動いているターミナルと終了して出力が残るターミナルで情報を返し、無い ID で 404、オリジンが違うとき 401 になることを確かめる。worktree の削除や片付けでシェルとジョブが終わるテストは、本物の `node-pty` と `ps` を使う。worktree のパスと環境でシェルが開き、`pwd` の出力が届くことは、本物の `node-pty` で 1 件だけ確かめる
- 単体 (ターミナルの URL): タブに記録が無い状態で `loadScreen` を呼び、GET `/api/terminals/:id` の応答から記録を作って画面を開き、記録をタブに保存することを確かめる
- 単体: 入力のモードのキーの扱い (Ctrl+] でモードが変わり、プログラムへは送らない。Ctrl+[ は `\x1b` を送る) を、xterm.js を偽物に替えて確かめる。Normal モードの出力の受け取りを確かめる。末尾の行にいるときだけついて行くことと、古い行が消えたときにカーソルが付いて行くことである。選んだ範囲と、選ばないときのカーソルの行からストックに入る引用の文も確かめる。折り返しの境目の空白が残ることを含める。ほかに次を確かめる。案内の行の 3 つの場面で Normal に移り、Enter とボタンでつなぎ直し、`i` で新しいシェルを開くこと。Normal のあいだプログラムへ何も送らないこと (`disableStdin` とフォーカス)。つなぎ直したときに選択を抜けること。選択のあいだは出力が届いてもカーソルが末尾へついて行かないこと。xterm.js 自身のカーソルを隠し、入力のモードで戻すこと
- 単体 (ツリーの行の操作): ツリーを、ターミナルを開く口と終える API を偽物にして描画する。`dd` で確認の文が出て、`y` でその id の終える API が呼ばれ、終了のメッセージを出して読み直すことを確かめる。404 ではエラーのメッセージを出して読み直し、500 ではエラーのメッセージを出して読み直さないことも確かめる。Enter では、開く口にプロジェクトと worktree が渡り、会話が渡らないことを確かめる
- 結合 (ツリーの行): 画面のサーバーを、偽物の擬似端末で動かす。`GET /api/projects` の応答にそのターミナルの行があることと、`DELETE /api/terminals/:id` かシェルの終了のあとに行が無くなることを確かめる。配信の `inbox` は購読を偽物にして、`project_ids` 付きの `changed` を確かめる。シェルの中のコマンドが止まることは、worktree の削除と同じく本物の `node-pty` と `ps` で確かめる
- 単体 (ホームのディレクトリ): 一覧の画面で Space g を押すと、開く口にプロジェクトも worktree も会話も渡らず、見出しが「ターミナル  ホームのディレクトリ」になることを確かめる。ツリーは `homeTerminals` に行があるときだけ `ホーム` の見出しを出し、その行の Enter で開く口にプロジェクトが渡らないことを確かめる
- 結合 (ホームのディレクトリ): 画面のサーバーを、ホームのディレクトリを一時のディレクトリに差し替え、偽物の擬似端末で動かす。`projectId` を `null` にして開くと、作業ディレクトリがそのディレクトリになり、`GET /api/projects` の `homeTerminals` にその行が出ることを確かめる。`projectId` が `null` で `worktreeId` か `conversationId` があれば 400 になることも確かめる
- E2E: プロジェクトの画面で Space g を押し、ターミナルを開いて `pwd` を実行し、プロジェクトのディレクトリで開いていることを出力で確かめる。作業ディレクトリが正しいことは、本物の `node-pty` の 1 件で確かめる

E2E 対象動線: （US-068）プロジェクトの画面で Space g を押すと、プロジェクトのディレクトリでターミナルが開く

E2E 対象動線: （US-068）ターミナルの入力中に Normal モードへ移ると、色の付いた出力のまま Vim と同じキーで読め、箇所を選んでストックできる

E2E 対象動線: （US-068）ターミナルを開いたまま別の画面へ移り、左のツリーでプロジェクトを展開すると、そのターミナルが並ぶ。行を選ぶとターミナルの画面に戻って続きが表示される

Normal モードで読む流れは `e2e/worktree-terminal.spec.ts` に足す。会話からターミナルを開き、色を付けた 2 行を出すコマンド (`printf`) を実行する。Ctrl+] で Normal モードへ移り、出力の色が残ること (xterm.js の行の文字の色) と、ステータス行が NORMAL になることを確かめる。`k` を 2 回押して出力の 1 行目へ移り、`^` で行の頭へ移って、`v` と `e` で最初の語を選ぶ。Space c で指示を書き、Esc で入力欄を Normal にして Enter でストックに入れる。Space l のストックの一覧に「ターミナル」の件が選んだ語の引用で出ることを確かめる。選んだ状態の画面を撮影する

ツリーから戻る流れは `e2e/worktree-terminal.spec.ts` で確かめる。会話から Space g でターミナルを開き、印の文字を出力するコマンドを実行する。一覧に移って左のツリーのプロジェクトを展開し、`$ main` にフォーカスを移す。Enter で戻ると、同じターミナルに印の文字が見える。展開したツリーと戻った画面を撮影する。
