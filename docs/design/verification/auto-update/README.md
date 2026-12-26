# 自動の更新の TLA+ モデル

`docs/design/features/operations.md`「自動の更新」の、同時実行と二重実行を確かめるモデルである。

## 何を確かめるか

| 不変条件 | 意味 |
| --- | --- |
| `NoWorkDuringSwitch` | 更新のために止め始めてから新しい版を起動し直すまでのあいだ、AI とアプリの作業が動いていない。更新中のゲートが掛かっているあいだも動いていない |
| `NoPendingDuringSwitch` | 更新のために止め始めてから新しい版を起動し直すまでのあいだ、受け付けてまだ始まっていない作業が残っていない。更新中のゲートが掛かっているあいだも残っていない |
| `GateOnlyDuringSwitch` | 更新中のゲートは、準備から切り替えを頼んだあとまでしか掛かっていない |
| `SwapOnlyBuilt` | 起動し直す版は、ビルドが成功したコミットだけである。失敗したコミットやビルドしていないコミットに入れ替えない |
| `RunningMatchesDist` | 動いている 2 つのプロセスは、ディスクにある版と同じコミットで動いている |
| `UpdateNeedsDiff` | 更新を始めるのは、最新の main と動いている版に差があるときだけである |
| `TargetIsMain` | ビルドする対象は、main のコミットのうち、動いている版と違うものである |
| `RestoreKeepsDist` | 復元のあいだは版を入れ替えない |
| `StartingUpdateIsNew` | 更新で起動し直すときは、動いていた版と違うコミットになる |
| `GateClearedWhenIdle` | 待っているあいだは、更新中のゲートが掛かっていない |

## モデルの範囲

- 版は `0..MaxCommit` の 3 つ (図は 2 つ) で表す。main は進むだけで戻らない。main が巻き戻ったときの判断 (`git merge-base --is-ancestor`) はモデルに含めない
- AI とアプリの作業は、`WorkKinds` のどれか 1 つが動いている状態で表す。`full.cfg` の 13 種は、会話、裏のタスク、教訓の回、改善案の回・返信・反映、マージ、衝突の解決、PR の自動マージ、題名、定期レポート、タスクの分類、バックアップである。`chart.cfg` は図を小さくするため 2 種に絞る
- 依頼の受理 (`AcceptWork`) と、実際の作業の開始 (`BeginAcceptedWork`) を分けて持つ。入口のゲートだけでは、受理済みの依頼が待ちのあとに始まることを止められないためである。止まっているかの判定に受理済みの作業を含めるか (`TrackPending`)、作業を始める直前にゲートを確かめるか (`CheckAtStart`) を切り替えられる。`CheckAtStart` は `TrackPending` と組み合わせたときだけ違いを生む。開始直前の確認だけの効果はモデルの対象外である
- 親 (`scripts/prod.mjs`)、ランナー、画面のサーバーの 3 つと、配信する成果物 (`.mantra-prod/dist`) のコミット、ステージングのビルド、更新中のゲート、受理済みの作業を状態に持つ。モデルの `distCommit` は配信する成果物のコミットを指す
- 親が更新を断るのは復元の途中だけとして表す。更新の途中と停止のあとに来た依頼は、親の段階で受け付けない (断りを返す) ことを前提にする
- `NoDeadlock` はモデルに書かず、TLC の既定の検査に任せる。終端の状態には変化しない `Done` アクションがある
- 含めないもの: 5 分の確認の間隔、失敗した対象のコミットを 30 分空ける待ち、一時の作業場所でのビルドと `node_modules` の入れ替え、起動の知らせ (`ready`) を待つ間の起動失敗、実際のコマンドの失敗の中身、git の取得の中身、プロセスの終了にかかる時間、画面の表示、通常のターミナル
- モデルは設計のプロトコルを表す。実装の関数と 1 対 1 には対応しない

## 実行

`tla2tools.jar` と Java 11 以上 (例: Adoptium Temurin の JRE 21) を用意し、TLC を直接動かす。

- `tla2tools.jar`: v1.7.4 (https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar)
- SHA-256: `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`

```sh
java -cp tla2tools.jar tlc2.TLC -metadir /tmp/tlc-states -config full.cfg SelfUpdate.tla
java -cp tla2tools.jar tlc2.TLC -metadir /tmp/tlc-states -config nogate.cfg SelfUpdate.tla
java -cp tla2tools.jar tlc2.TLC -metadir /tmp/tlc-states -config noidle.cfg SelfUpdate.tla
java -cp tla2tools.jar tlc2.TLC -metadir /tmp/tlc-states -config nostaged.cfg SelfUpdate.tla
java -cp tla2tools.jar tlc2.TLC -metadir /tmp/tlc-states -config nopending.cfg SelfUpdate.tla
```

`-metadir` を付けると、TLC の作業用のファイル (`states/`) をリポジトリに残さない。

pstack の `/statechart` のスクリプトを使うと、不変条件の違反を利用者の言葉の手順で出し、図も作れる。`TLA2TOOLS` に jar、`JAVA` に java のパスを渡す。

```sh
JAVA=<java のパス> TLA2TOOLS=<tla2tools.jar のパス> \
  <pstack の statechart スクリプト> SelfUpdate.tla --config chart.cfg --view view.ts --out <出力先>
```

Java や TLC を用意できないときは、プレイブック `harness/skills/dev-spec/references/playbooks/concurrency.md`「達成できないとき」に従い、検証できなかったことを記録する。

## 結果

- `full.cfg` (正しい設計、作業 13 種): 2,307 の状態を調べ、10 の不変条件と `NoDeadlock` がすべて成り立つ
- `nogate.cfg` (更新中のゲートを外した版): `NoWorkDuringSwitch` と `NoPendingDuringSwitch` が成り立たない。切り替えを頼んで親が止め始めたあとに AI の作業が始まる
- `noidle.cfg` (準備を始める前の停止の確認を外した版): `NoWorkDuringSwitch` が成り立たない。AI が動き始めたあとに準備が始まる
- `nostaged.cfg` (ビルドの成功を待たずに main を入れ替える版): `SwapOnlyBuilt` が成り立たない。準備のあいだに main が進むと、ビルドしていないコミットに入れ替わる
- `nopending.cfg` (受理済みの作業を止まっていると扱わず、開始の直前にもゲートを確かめない版): `NoPendingDuringSwitch` と `NoWorkDuringSwitch` が成り立たない。受理済みの依頼が残ったままゲートが掛かり、そのあと作業が始まる
- `chart.cfg` (`MaxCommit = 1`、作業 2 種): 151 の状態。図を書くための小さな設定である
