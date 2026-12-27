# worktree の準備の TLA+ モデル

`docs/design/features/worktree-preparation.md`「会話を始めてから worktree を作り終えるまで」と「特性と検証」の、同時実行と二重実行を確かめるモデルである。

## 何を確かめるか

| 不変条件 | 意味 |
| --- | --- |
| `NoDeliverBeforeReady` | 作成が終わって状態が `ready` になるまで、預けた指示を AI に届けない |
| `NoDeliverAfterClose` | 閉じた会話に預けた指示を届けない |
| `NoCloseWhilePreparing` | 作成中の会話を閉じない |
| `SingleCreation` | 動いている worktree の作成は同時に 1 つまでである |
| `RetryOnlyFromFailed` | worktree を作り直すのは、状態が `failed` のときだけである |
| `QueueNotLost` | 消した会話を除き、預けた指示は配達されるまで残る |

## モデルの範囲

- 準備の状態は `none` / `preparing` / `ready` / `failed` の 4 つとする。会話を作る前の `none` から始め、`preparing` から `ready` か `failed` に進み、`failed` から `preparing` に戻せる
- 預けた指示の数 (`queued`) と届けた指示の数 (`delivered`) と送った指示の総数 (`sent`) は 0〜2 とする。預ける操作は、作成中・失敗中・作成済みの会話でできる
- 閉じたか (`closed`)、消したか (`deleted`)、作り直しを始めたときの状態 (`retryFrom`)、動いている作成の数 (`running`)、閉じた会話に届けたか (`deliveredAfterClose`) を持つ
- 閉じる・削除・作り直しは、確認と書き込みを 1 つのアクションにし、間に別のアクションが入らないようにする
- 守りたい仕組みを 1 つずつ外した版を定数で切り替える。`AllowDeliverWhilePreparing` は作成中に届ける、`AllowCloseWhilePreparing` は作成中に閉じる、`AllowRetryFromPreparing` は作成中に作り直す、`AllowDeliverWhileClosed` は閉じた会話に届ける
- 含めないもの: 作成の段階 (`starting` / `fetching` / `creating` / `verifying`)、git の取得とフックの失敗の中身、途中の worktree の片付け、画面のサーバーの再起動、プロジェクトの解除、ファイルとターミナルの断り、指示の本文と画像、共有排他のロックの取得そのもの (単一飛行は `running` の上限で表す)
- `NoDeadlock` はモデルに書かず、TLC の既定の検査に任せる。どの状態でも変化しない `Done` アクションがある

## 実行

`tla2tools.jar` と Java 11 以上 (例: Adoptium Temurin の JRE 21) を用意し、TLC を直接動かす。

- `tla2tools.jar`: v1.7.4 (https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar)
- SHA-256: `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`

```sh
jar=<tla2tools.jar のパス>
work=$(mktemp -d)
cp WorktreePreparation.tla full.cfg deliver.cfg close.cfg retry.cfg closedeliver.cfg "$work"
cd "$work"
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config full.cfg WorktreePreparation.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config deliver.cfg WorktreePreparation.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config close.cfg WorktreePreparation.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config retry.cfg WorktreePreparation.tla
java -cp "$jar" tlc2.TLC -metadir /tmp/tlc-states -config closedeliver.cfg WorktreePreparation.tla
```

`-metadir` を付けると、TLC の作業用のファイル (`states/`) をリポジトリに残さない。不変条件が成り立たないときに TLC が書くトレース (`WorktreePreparation_TTrace_*.bin` / `.tla`) も一時ディレクトリに置くため、リポジトリに残らない。

Java や TLC を用意できないときは、プレイブック `harness/skills/dev-spec/references/playbooks/concurrency.md`「達成できないとき」に従い、検証できなかったことを記録する。

## 結果

- `full.cfg` (正しい設計): 173 の状態を調べ、79 の状態が見つかり、6 つの不変条件と `NoDeadlock` がすべて成り立つ (探索の深さ 11)
- `deliver.cfg` (作成中に届ける版): `NoDeliverBeforeReady` が成り立たない。会話を作ったあと、作成が終わる前に指示を届けている (11 の状態、9 の状態が見つかる)
- `close.cfg` (作成中に閉じる版): `NoCloseWhilePreparing` が成り立たない。会話を作ったあと、作成が終わる前に閉じている (7 の状態、6 の状態が見つかる)
- `retry.cfg` (作成中に作り直す版): `SingleCreation` が成り立たない。作成中の会話で作り直すと、動いている作成が 2 つになる (`RetryOnlyFromFailed` も成り立たない) (7 の状態、6 の状態が見つかる)
- `closedeliver.cfg` (閉じた会話に届ける版): `NoDeliverAfterClose` が成り立たない。作成が終わったあと会話を閉じ、そのあとで預けた指示を届けている (53 の状態、33 の状態が見つかる)
