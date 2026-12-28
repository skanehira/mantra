# マージが済んだときの片付けの TLA+ モデル

`docs/design/features/worktree-terminal.md`「マージが済んだときの片付け」と「特性と検証」の、同時実行と二重実行を確かめるモデルである。

## 何を確かめるか

| 不変条件 | 意味 |
| --- | --- |
| `InputKeepsWorktree` | 片付けの依頼が残っているあいだに開発者の入力が届いたら、その worktree は消えない |
| `DeliveredHasWorktree` | 開発者の入力を AI に届けるとき、その会話の worktree がある |
| `RemovedOnlyAfterMerge` | 閉じていない会話の worktree は、マージが済んだあとにだけ消える |

## モデルの範囲

- worktree は `present` / `removed` の 2 つ、会話の工程は `none` / `done` / `reply` の 3 つ、片付けの依頼は `none` / `pending` / `handled` の 3 つとする
- 排他を持つ処理は `free` / `cleanup` / `restore` / `close` の 4 つとする。worktree 単位の共有排他を表す
- 片付けは、依頼が残っているときに排他を取り (`TakeCleanup`)、検査し (`CheckCleanup`)、削除する (`RemoveWorktree`)。`RemoveWorktree` は `CheckCleanup` で決めた結果に従い、検査のあいだに別のアクションが入っても、検査の結果を覆さない
- 開発者の入力は、排他を取って記録する。`AllowInputWithoutLock` は排他を取らずに記録する版である
- 片付けの検査は、工程が `done` のときに通る。`AllowRemoveAfterReply` は工程が `reply` でも通す版である
- `AllowCleanupBeforeMerge` は、依頼が無く、マージもされていないときから片付ける版である
- 開発者の入力を AI に届けるのは、worktree があるときである。`AllowDeliverWithoutWorktree` は worktree が無くても届ける版である
- worktree を作り直す処理は、排他を取って行う。片付けのあとに開発者の入力が届くと、worktree を作り直してから AI に届ける
- 閉じる操作は排他を取って worktree を消し、依頼を処理済みにする。途中で止まったときは排他を離し、依頼を残す
- 含めないもの: 開発者の入力で依頼を空にする処理 (依頼が残ったままでも、工程の検査で消さないことを確かめる)、削除済みの会話、共有・blocked・保護された worktree を残す結果、排他を取れないときや確かめているあいだに状態が変わったときの `unknown` と 30 秒後の再試行、依頼を空にする処理、工程が完了に戻る場合、ブランチの削除とリモートのブランチの確認、git の失敗、削除の途中経過の記録からの再試行、複数の会話、設計完了の会話の共有の扱い、プロジェクトの解除、ファイルとターミナルの断り
- `NoDeadlock` はモデルに書かず、TLC の既定の検査に任せる。どの状態でも変化しない `Done` アクションがある

## 実行

`tla2tools.jar` と Java 11 以上 (例: Adoptium Temurin の JRE 21) を用意し、TLC を直接動かす。

- `tla2tools.jar`: v1.7.4 (https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar)
- SHA-256: `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`

```sh
jar=<tla2tools.jar のパス>
work=$(mktemp -d)
cp MergeCleanup.tla full.cfg afterreply.cfg nolock.cfg deliver.cfg norequest.cfg "$work"
cd "$work"
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config full.cfg MergeCleanup.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config afterreply.cfg MergeCleanup.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config nolock.cfg MergeCleanup.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config deliver.cfg MergeCleanup.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config norequest.cfg MergeCleanup.tla
```

`-metadir` を付けると、TLC の作業用のファイル (`states/`) をリポジトリに残さない。不変条件が成り立たないときに TLC が書くトレース (`MergeCleanup_TTrace_*.bin` / `.tla`) も一時ディレクトリに置くため、リポジトリに残らない。

Java や TLC を用意できないときは、プレイブック `harness/skills/dev-spec/references/playbooks/concurrency.md`「達成できないとき」に従い、検証できなかったことを記録する。

## 結果

- `full.cfg` (正しい設計): 88 の状態を調べ、31 の状態が見つかり、3 つの不変条件と `NoDeadlock` がすべて成り立つ (探索の深さ 11)
- `afterreply.cfg` (工程が完了でなくても消す版): `InputKeepsWorktree` が成り立たない。開発者の入力が届いたあとに、片付けが worktree を消している (33 の状態、16 の状態が見つかる、深さ 6)
- `nolock.cfg` (入力を排他を取らずに記録する版): `InputKeepsWorktree` が成り立たない。片付けが検査を済ませて排他を持っているあいだに開発者の入力が記録され、そのあとで worktree が消えている (48 の状態、20 の状態が見つかる、深さ 6)
- `deliver.cfg` (worktree が無くても AI に届ける版): `DeliveredHasWorktree` が成り立たない。片付けが worktree を消したあとに、作り直さずに開発者の入力を AI に届けている (60 の状態、24 の状態が見つかる、深さ 7)
- `norequest.cfg` (依頼が無くても片付ける版): `RemovedOnlyAfterMerge` が成り立たない。マージも依頼も無い会話の worktree を消している (26 の状態、13 の状態が見つかる、深さ 4)
