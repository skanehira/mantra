---
name: dev-feat-impl
description: >-
  1 件の issue、または設計書と確定した要件を実装する会話のスキル。対象を受け取り、対象が無ければ実装せずに終わる。 implementer →
  review-impl → high と medium の修正 → 検証 → 証跡を会話に並べて merge_approval の工程へ知らせる
  までの実装ループを 1 本にまとめる。自分からは PR を作らず push もしない。PR を出して CI がパスしたらマージする操作でアプリから頼まれたときだけ、PR の作成と push を行う。マージは開発者が会話の「マージ」ボタンで承認し、 アプリが手元の既定ブランチに
  squash merge し、origin があるときは push する。dev-impl が作る子の会話と、dev-feat-spec の complete_design の
  引き渡し先の両方で使う。
allowed-tools: Read, Edit, Write, Glob, Grep, Bash, Agent, Skill
model: opus
argument-hint: '[issue 番号]'
---
# dev-feat-impl — 1 issue の実装ループ

- 種別: skill (手順書)

1 件の issue、または設計書と確定した要件を実装し、検証と証跡まで終えて、マージ承認の工程へ知らせる。自分からは PR を作らず、push もしない。PR を出して CI がパスしたらマージする操作でアプリから頼まれたときだけ、PR の作成と push を行う (マージと issue を閉じるのはアプリ)。マージはアプリが開発者の承認で行い、origin があるときは既定ブランチを push する。

**`<HARNESS_ROOT>`**: このスキルの置き場所 (起動したときに渡される、この SKILL.md があるディレクトリ) の 2 つ上のディレクトリの絶対パスに置き換えて読む。subagent (dev-impl-implementer・review-impl) を起動するときは、依頼の本文の先頭に `HARNESS_ROOT=<その絶対パス>` の 1 行を入れる。

## Step 0: 対象を確かめる

- 引数か会話の指示から対象を取る。issue 番号があれば、`gh issue view <N> --repo <REPO_SLUG> --json number,title,body,state,labels` で本文とラベルを読む。その issue が存在しない・close されているなら、実装せずに理由を報告して終わる。
- issue 番号が無いときは、会話の指示にある設計書 (`docs/design/features/` など)、確定した要件、受け入れ条件、追加の指示を読む。どちらも無ければ実装せずに理由を報告して終わる。
- 作業ディレクトリは会話の worktree である。未コミットの変更があれば実装を始める前に扱いずれかを決め、作業を始める。
- `docs/design/DESIGN.md` があれば「開発・検証コマンド」と「既知の制約」を読む。設計書があれば読む。
- 設計書の「特性と検証」の節と、参照されている 2 層のプレイブック (`<HARNESS_ROOT>/skills/dev-spec/references/playbooks/<特性>.md` と `docs/design/playbooks/<特性>.md`) を読む。設計書に「特性と検証」の節が無いとき、または当てはまる特性が無いときは、検証を実行しない。手順は `<HARNESS_ROOT>/skills/dev-spec/references/characteristics.md` に従う。

## Step 1: 実装 (implementer subagent)

`dev-impl-implementer` subagent をモデル opus を明示して起動する。渡すものは対象 (issue があればその本文、無ければ設計書のパスと確定した要件)、作業ディレクトリ、テストと DoD の実行コマンドである。実装は TDD (RED → GREEN → REFACTOR) で行わせる。設計書の「特性と検証」に当てはまる特性があるときは、検証の実行も implementer に任せる。implementer の報告 (`summary`、`test_result`、`dod_result`、`docs_updates`、`verification`、証跡の撮り方) を受け取り、`verification` は Step 7 で確かめる。

## Step 2: レビューと修正 (review-impl subagent)

`review-impl` subagent をモデル opus を明示して起動し、差分を fresh context で検査させる。high が無くなるまで、指摘の修正と確認レビューを繰り返す。

- 修正は implementer に渡すか、親が直す。親が直したら確認レビューを通す。
- medium は直すか、直さない理由を最終報告に書く。
- 収束しないときは、残った指摘と状況を報告して止まる。

## Step 3: コミットと検証

1. 変更を論理単位で Conventional Commit にする (`<HARNESS_ROOT>/guidelines/core/commit.md`、STRUCTURAL / BEHAVIORAL の分離)。コミットの実行は Haiku subagent に委譲してよい (メッセージの起草とステージ対象は親が決める)。
2. マージ承認を知らせる前に、既定ブランチの最新を必ず取り込む (`git merge <既定ブランチ>`)。衝突したら解き、変更をコミットしてマージを終える。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、Step 2 の確認レビューをやり直す。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書く。push はしない。
3. プロジェクトのテスト全体・lint・フォーマット検査を、既定ブランチを取り込んだ後にまとめて 1 回実行し、すべて exit code 0 を確かめる。issue があれば `## DoD`、無ければ設計書の「テスト方針」に書かれたコマンドも実行する。出力が巨大なもの (E2E など) は実行だけ Haiku subagent に委譲する。失敗したら Step 2 に戻る。
   **差分と無関係な失敗の切り分け**: 落ちたのが差分の触れていないテストだけのときは、次を 1 回ずつ試す。全体の流し直しは繰り返さない。
   1. 落ちたテストだけを単独で実行する
   2. 並列度を下げて全体を 1 回実行する
   3. 変更前のコミットで同じ条件で実行する (`git -C <作業ディレクトリ> worktree add --detach <一時パス> <実装を始めた時点のコミット>` で別の worktree を作り、終わったら消す)
   1 か 2 で通ったときと、3 でも同じく落ちたときは差分と無関係と判断し、試したコマンドと結果・根拠を最終報告に書いて先へ進む。
4. 設計書の「特性と検証」に当てはまる特性があるときは、implementer の `verification` の結果を Step 7 で確かめる。目標を満たさないか計測できなかったときは、Step 5 に進まず Step 7 に従う。

## Step 4: 証跡を会話に並べる

実装と検証が終わったら、画面の証跡 (スクリーンショットか動画) と API の実行結果を撮る。媒体は `<HARNESS_ROOT>/guidelines/core/verification.md`「証跡の媒体」に従い、撮り方は `<HARNESS_ROOT>/skills/workflow-create-pr/references/evidence.md` の手順で行う。画面に触れる issue では、golden path の外の変更でも証跡を撮り、証跡のために E2E を増やさない。撮った画像と動画のフレームは Read で開いて確かめる。撮り直しは別のファイル名で撮る。証跡は PR に貼らず、会話に並べる (画像・動画と実行結果の本文)。撮り直しが必要になったら、同じ手順で撮り直す。UI に触れる issue で `screens` と `videos` が両方空のときは、`note` が画面に触れない変更か実アプリを動かせない理由を示していることを確かめ、そうでなければ実装者に撮り直させる。設計書の「特性と検証」の検証を実行したときは、計測の結果 (条件・手順・値・判定) を証跡に書く。計測の結果は `manifest.json` には入れない。

## Step 5: マージ承認を知らせる

アプリの `report_conversation_stage` ツールで `merge_approval` を知らせる。入力を `{ "stage": "merge_approval" }` とし、対象の issue があるときだけ `issues` に番号の配列を足す (`{ "stage": "merge_approval", "issues": [<N>] }`)。issue の番号は正の整数の配列で渡す。

- 設計書の「特性と検証」の目標を満たしていないか、計測できなかったときは、`merge_approval` を知らせない。Step 7 に従って開発者に判断を仰ぎ、番を終える。
- 作業場所に未コミットの変更が残っていれば、先にコミットする。未コミットの変更があると `merge_approval` は受け付けられない。
- 会話に open の PR があると `merge_approval` は受け付けられない。自分からは PR を作らない。PR を出して CI がパスしたらマージする操作でアプリから頼まれたときだけ作る。
- 知らせが成功したら、開発者に「証跡を確かめて、会話の中の『マージ』か『PRマージ』のボタンで承認してください」と伝えて終わる。マージと issue の close はアプリが行う。自分からは merge や push をしない (PR の自動マージで頼まれたときを除く)。

## Step 6: マージ承認のあとの対応

- 開発者が会話に指摘を書くと、工程は `implement` に戻り、承認の記録が消える。指摘に沿って Step 1〜5 をやり直す。
- マージでコンフリクトすると、工程が `implement` に戻り、会話に `merge_conflict` の発言が届く。既定ブランチの変更を取り込み (`git merge <既定ブランチ>`)、衝突を解き、変更をコミットしてマージを終える。既定ブランチの変更を取り込んだことで自分の変更の振る舞いが変わったとき (ロジックや画面・応答に手を入れた)、またはテストを直したときだけ、レビューと検証をやり直す。両方の変更を機械的に並べただけなら省き、省いた理由を開発者への報告に書く。画面や応答が変わるなら証跡も取り直し、変わらないときはすでに会話にある証跡のままでよい。
  - 振る舞いやテストを変えておらず、証跡も取り直さないときは、`report_conversation_stage` で `merge_approval` を `auto_merge: true` 付きで知らせる (`{ "stage": "merge_approval", "issues": [<N>], "auto_merge": true }`)。アプリが列の後ろに並べ直して自動でマージし直す。
  - 振る舞いやテストを変えたときや証跡を取り直したときは、`auto_merge` を付けずに `merge_approval` を知らせ、開発者の承認を待つ。ツールの結果に上限に達したと書かれたときも、そのまま開発者の承認を待つ。
  - 衝突を解いているあいだに開発者の入力が届いたときは、`auto_merge` を付けずに `merge_approval` を知らせ、開発者の承認を待つ。`auto_merge: true` の知らせが失敗したときも、`auto_merge` を付けずに知らせ直す。
- PR を出して CI がパスしたらマージする操作で、アプリから PR の作成を頼む発言 (`pr_merge`) が届いたときは、`/workflow-create-pr` の非対話モード (`--yes`) で PR を作る。URL を `report_pull_request` で知らせて番を終える。PR は自分でマージせず、issue も閉じない。
- アプリから PR の CI の失敗かコンフリクトを直すよう頼む発言 (`pr_merge`) が届いたときは、PR のブランチで直してコミットし、push して番を終える。振る舞いや仕様の判断が要るときは、勝手に変えずに開発者に質問する。PR は自分でマージせず、issue も閉じない。
- マージが済むとアプリが工程を `done` にし、対象の issue があれば issue を close する。AI が `done` を知らせる必要はない。

## Step 7: 検証の結果を確かめ、届かないときは開発者に判断を仰ぐ

Step 1 の implementer の報告と Step 3 の検証で、設計書の「特性と検証」の結果を確かめる。検証が無いときは Step 0 に従う。詳しい手順は `<HARNESS_ROOT>/skills/dev-spec/references/characteristics.md` にある。

implementer の報告の `verification` を受け取り、次の表で次のことを決める。

| 計測できた | 目標を満たす | 次のこと |
| --- | --- | --- |
| はい | はい | 完了。計測の結果 (条件・手順・値・判定) を Step 4 の証跡に残し、Step 5 に進む |
| はい | いいえ | 開発者に判断を仰ぐ |
| いいえ | どれでも | 計測できない理由を添えて、開発者に判断を仰ぐ |

- 開発者に判断を仰ぐときは、`merge_approval` を知らせずに番を終え、開発者の回答を待つ
- 開発者に書く内容は、現在の計測値と目標との差、試したことと結果、届かない理由、選択肢と推奨である
- 選択肢は、A (推奨) 目標を緩める、B 設計やスコープを変える、C 既知の制約として記録して進める、D 環境を整えて再計測する、の 4 つを並べる。推奨は、試したことと結果、残る制約から決める
- 開発者の回答を受けたら、次のように進める
  - A (目標を緩める): 設計書の「特性と検証」の目標を直し、回数を 0 から数え直して、Step 1 に戻して implementer に再計測させる
  - B (設計やスコープを変える): 設計書の契約とスコープを開発者の決定に合わせて直し、回数を 0 から数え直して、Step 1 に戻す
  - C (既知の制約として記録して進める): 設計書の「特性と検証」に、計測値、目標、差、理由を既知の制約として書き、Step 4 の証跡と Step 5 のマージ承認に進む
  - D (環境を整えて再計測する): 環境かデータを整え、回数を 0 から数え直して、Step 1 に戻す
- 設計書への書き戻しは dev-feat-impl が行う。review-impl は、特性と検証の目標値・計測条件の書き戻しを、設計書に無かった挙動の決まりとして扱わない
- 計測の結果は、実装の会話の証跡に、条件・手順・値・判定を書く。`manifest.json` には入れない

## テスト

- 結合と E2E はプロジェクトのコマンドに従う。実装した振る舞いの受け入れ基準を確かめるテストを足す。
- テストのコマンドは `docs/design/DESIGN.md`「開発・検証コマンド」に従う。

## 関連

- `dev-impl`: ready の issue を並べてこのスキルの会話を作るオーケストレーター
- `dev-feat-spec`: 対話で設計し、`complete_design` でこのスキルの会話へ渡す
- `dev-bugfix`: バグ修正のループ
