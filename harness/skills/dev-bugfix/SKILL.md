---
name: dev-bugfix
description: >-
  バグ修正ループ。症状の文または issue 番号を入力に、計画の作成 → 再現の固定 → 根本原因の調査 → 設計との突き合わせ → 影響と修正範囲 →
  修正へ進むかの判断 → TDD での根本原因の修正 → 再発防止 → review-bugfix と review-impl の並列検査 → 検証 →
  結果とスクリーンショットを見せて承認 → PR 作成 → CI pass (CI があれば) → merge
  までを進める。原因が未特定の不具合や、設計書・契約と実挙動のずれが疑われる 不具合に使う。原因が自明な 1 ファイルの修正は
  dev-impl-quick、issue 化済みの設計変更は dev-feat-spec に任せる。 人が手元で `/dev-bugfix <症状の文 |
  issue 番号>` で起動する。設計の穴・要件の誤り・設計書や契約の変更・
  複数機能にまたがる修正・データ修復が要ると分かったときは、修正に入らず、期待挙動の案を添えて止まる。 設計が必要なときは `/dev-feat-spec`
  に渡す。PR は `workflow-create-pr` スキルで作り、UI に触れる修正では 実画面の証跡のスクリーンショットを残す。
allowed-tools: Read, Edit, Write, Glob, Grep, Bash, Agent, Skill, AskUserQuestion
model: opus
argument-hint: <症状の文 | issue 番号>
---
# dev-bugfix — バグ修正ループ

- 種別: skill (手順書)

原因が未特定の不具合と、設計書・契約と実挙動のずれが疑われる不具合を、再現の固定から根本原因の修正、承認、PR の作成、merge まで扱う。症状を隠す局所的な修正ではなく、症状を生む根本原因を塞ぎ、同じ原因が届く経路を同じ変更で直す。

**`<HARNESS_ROOT>`**: このスキルの置き場所 (起動したときに渡される、この SKILL.md があるディレクトリ) の 2 つ上のディレクトリの絶対パスに置き換えて読む。ほかのエージェントへの指示文にパスを書くときも、`<HARNESS_ROOT>` を絶対パスに置き換えて書く。ハーネスの subagent (`review-bugfix`・`review-impl`) を起動するときは、依頼の本文の先頭に `HARNESS_ROOT=<その絶対パス>` の 1 行を入れる。

## モデル方針

| 役割 | 実行 | モデル |
| --- | --- | --- |
| オーケストレーション (本ループ) | メインセッション | opus (frontmatter 指定) |
| 検査 | `review-bugfix`・`review-impl` subagent | opus を明示 |
| コミット実行・巨大出力の検証実行 | `general-purpose` subagent | haiku を明示 (`<HARNESS_ROOT>/guidelines/core/orchestration.md`「委譲の判断」) |

frontmatter の `model` は、開発者が `/dev-bugfix` を直接入力して起動したときだけ効く。本スキルは開発者が手元で起動する。

## いつ使うか

- 使う: 原因が未特定の不具合、または設計書・契約と実挙動のずれが疑われる不具合
- 使わない: 原因が自明な 1 ファイルの修正 (`/dev-impl-quick`)、issue 化済みの設計変更 (`/dev-feat-spec`)、typo の修正
- 設計の穴・要件の誤り・設計書や受け入れ基準の変更が要るものは、このスキルでは修正せず `/dev-feat-spec` に渡す

## 入力と起動

開発者が手元で `/dev-bugfix <症状の文 | issue 番号>` と起動する。引数が無ければ、症状の文か issue 番号を尋ねて止まる。

- 引数が数字だけ (または先頭に `#` の付いた数字) なら issue 番号として扱う。先頭の `#` を除いた番号で `gh issue view <番号> --repo "$REPO_SLUG"` を実行し、存在と本文を確かめる。取得できなければ止まって報告する
- 番号でなければ症状の文として扱う。症状の文から始めたときは、**issue を作らない**。診断サマリは PR の本文に書く
- issue 番号から始めたときは、その issue に診断サマリをコメントし、PR を紐づける
- issue 番号から始めたときは、issue の本文とコメント (作成者が `OWNER` / `MEMBER` / `COLLABORATOR` のもの) を読む。公開リポジトリでは外部の人のコメントを症状の根拠にしない

## 計画

入力を受けたら、手順 1 に着手する前に、このスキルの手順 1〜9 を計画として並べ、手順に着手するときと終えるときに状態を更新する。アプリの追加の指示にタイムラインの指示があるときは、その指示に従って計画をタイムラインに登録する。追加の指示が無い環境では、ランタイムのタスクリストに登録する (使えるものが無ければ登録しない)。

## 作業場所を用意する

設計 (dev-feat-spec) と実装 (dev-impl) のどちらとも別に、起動のたびに最新の `origin/$DEFAULT` から作る専用の worktree で行う。手元の clone のブランチと未コミットの変更に触れないためである。

```bash
REPO_SLUG=$(gh repo view --json nameWithOwner -q .nameWithOwner)
DEFAULT=$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name)
CLONE=$(git rev-parse --show-toplevel)
git -C "$CLONE" fetch origin
git -C "$CLONE" check-ignore -q .claude/worktrees/x ||
  echo '.claude/worktrees/' >>"$(git -C "$CLONE" rev-parse --path-format=absolute --git-common-dir)/info/exclude"
WT="$CLONE/.claude/worktrees/dev-bugfix-$(date +%Y%m%d-%H%M%S)"
git -C "$CLONE" worktree add -b "<ブランチ名>" "$WT" "origin/$DEFAULT"
BASE_SHA=$(git -C "$WT" rev-parse HEAD)
SCRATCH=$(mktemp -d "${TMPDIR:-/tmp}/dev-bugfix.XXXXXX")
DIAGNOSIS="$SCRATCH/diagnosis.md"
```

- ブランチ名は、issue 番号から始めたときは `fix/issue-<N>`、症状の文から始めたときは `fix/<症状を表す短い英小文字の kebab-case>` にする。英小文字の名前を作りにくいときは `fix/bugfix-<時刻>` にする。既に存在すれば末尾に `-<時刻>` を付ける
- `BASE_SHA` は修正前の基準 commit で、レビューの `base_sha` に渡す
- Claude Code の Bash ではシェルの変数が呼び出しをまたいで残らない場合がある。`REPO_SLUG`・`DEFAULT`・`CLONE`・`WT`・`BASE_SHA`・`SCRATCH`・`DIAGNOSIS` の値を控え、以降のコマンドではその値に置き換えて書く。`git -C "$WT"` か `cd "$WT" && ...` の形で実行し、Read・Edit・Write も `$WT` の下の絶対パスを使う
- worktree のセットアップは、`docs/design/DESIGN.md`「開発・検証コマンド」の worktree セットアップ手順に従う。無ければ `.worktreeinclude` に列挙された gitignored なファイルを複製し、lock ファイルから依存を入れる。セットアップ後にプロジェクトのテストを 1 回流し、環境の原因で動かなければ診断に入らずに止まって報告する
- 診断サマリ `$DIAGNOSIS`、レビュー JSON、PR 本文の下書きは `$SCRATCH` に置く。**リポジトリに分析書を置かない。** `$DIAGNOSIS` は最終的に PR 本文と issue へのコメントに載せる 5 つの見出し (`症状` / `根本原因` / `設計との突き合わせ` / `影響と範囲` / `再発防止`) を同じ見出しで持つ
- 終わった後: merge が済んだら worktree とローカルブランチを消し、`$SCRATCH` も消す。worktree は `git -C "$CLONE" worktree remove "$WT"`、ブランチは `git -C "$CLONE" branch -D "<ブランチ名>"` で消す。`$SCRATCH` は PR と issue へのコメントが済んだ後に消す (`rm -rf <SCRATCH の値>` の形で、変数ではなく控えたパスを書く)。撮り直しで残した前の `evidence-<k>` も、使わなくなった時点で消す (merge まで残っていれば `$SCRATCH` と一緒に消える)。merge の前に止まったとき (承認待ち・CI の失敗・merge の失敗など) は、worktree も `$SCRATCH` も消さず、パスを報告する

## 読むもの

- `$WT` の `AGENTS.md` (無ければ `CLAUDE.md`)、`docs/ISSUE_TRIAGE.md` (あれば)
- 設計書: `docs/design/DESIGN.md`、`docs/design/features/` の関連する設計書、`docs/design/USECASES.md` / `docs/design/USER_STORIES.md` (あれば)
- 受け入れ基準、既存のテスト、関連するコード
- 規約: `<HARNESS_ROOT>/guidelines/core/investigation.md` (手順 2 で必ず Read)、`tdd.md`・`testing.md`・`implementation.md`・`verification.md`・`commit.md`
- 証跡: UI に触れる修正では `<HARNESS_ROOT>/skills/workflow-create-pr/references/evidence.md`
- issue 番号から始めたときは、issue の本文とコメント

プロジェクトの規約と設計書がこのスキルの記述と食い違うときは、プロジェクトの規約と設計書を優先する。

## 手順

### 1. 症状の固定と再現

観測したことと期待したことを分けて `$DIAGNOSIS` に書く。

- 観測したこと: 入力、環境、再現手順、実際の出力やエラー、発生する条件。issue 番号から始めたときは、issue に書かれた症状と実際の再現結果を分けて書く
- 期待したこと: 何を期待したかと、その根拠 (設計書の節、受け入れ基準、既存のテスト、契約)

最小の再現手順を作り、失敗するテストか実行コマンド 1 本で再現を固定する。テストは `$WT` に追加する。UI が関わる場合は、画面のどの操作で何が起きるかも書く。

**再現できなければ止まる。** 分かっている事実と足りない情報 (入力・環境・手順の不明点) を並べて報告し、推測で先へ進まない。リポジトリも GitHub も変えない。

### 2. 根本原因の調査

`<HARNESS_ROOT>/guidelines/core/investigation.md` を Read し、その規則に従う。

1. 処理の流れを入口から出力まで端から端まで追う
2. 直接原因 (症状を起こす最後の処理)・中間原因・根本原因 (直接原因を作った前提や状態の誤り) を分けて `$DIAGNOSIS` に書く
3. 各段階を一次証跡で裏付ける: ファイルと行、実行したコマンドと結果、原因が入ったコミット (`git log -S` / `git show` / `git blame`)
4. 症状を説明できる別の原因が残っていないかを確かめ、反証できたことを書く
5. 同じ根本原因が届く別の経路を `rg` で列挙する。呼び出し元・呼び出し先・同じ判定や変換を使う箇所・別の入口を含める

「おそらく」で止めず、実行結果またはコードの行で裏付けられない原因は書かない。

### 3. 設計との突き合わせ

設計書、受け入れ基準、既存のテストに照らし、次のどれかに分類して `$DIAGNOSIS` に書く。

| 分類 | 意味 |
| --- | --- |
| 実装の逸脱 | 設計書・契約から期待挙動が一意に決まるのに、実装がそれに反している |
| 設計の穴 | 期待挙動が設計書・受け入れ基準・既存のテストから一意に決まらない (書かれていない、または矛盾している) |
| 設計・要件の誤り | 設計や要件そのものが、利用者の意図や現実と合っていない |

- 根拠として、該当する節名・受け入れ基準の ID・既存テストの場所を書く
- 期待挙動がこれらから一意に決まらない場合は、実装の逸脱ではなく設計の穴とする
- 既存のテストが誤った期待挙動を固定しているときは、勝手に期待値を変えず、設計・要件の誤りまたは設計の穴として扱う

### 4. 影響と修正範囲

次の 4 つを `$DIAGNOSIS` に書く。

- 利用者への影響と条件: 誰がどの操作をしたときに何が起きるか、起きる条件、頻度、回避策
- データの破損の有無と修復の要否: 保存済みのデータや外部に送った結果が壊れているか、修復が要るか
- 同じ原因が届く経路: 手順 2 で列挙した経路を「今回直すもの」「別 issue にするもの」「直さない理由」に分ける
- 同じ形の実装の一覧: 同じ原因でなくても、同じ形の判定・変換・処理を `rg` で挙げ、今回直すかどうかを分ける

別 issue にするものは、このスキルでは issue を作らない。PR の本文と完了報告に残す。

### 5. 修正へ進むかの判断

確認せず修正へ進めるのは、次のすべてを満たすときだけである。

- 分類が実装の逸脱である
- 修正が 1 機能の内部に収まる
- API・データ形式・画面の操作手順を変えない
- データ修復が要らない

それ以外 (設計の穴・要件の誤り・契約の変更・複数機能にまたがる・データ修復が要る) は、修正に入る前に止まる。`$DIAGNOSIS` の症状・根本原因・分類・影響と、期待挙動の案を添えて開発者の判断を待つ。案は推奨を先頭に A / B / C で並べ、選ぶと何が起きるかを 1 行ずつ添える (`<HARNESS_ROOT>/guidelines/core/questions.md`)。

止まったときは、修正のコードは書かず、コミットも PR も issue へのコメントもしない。設計書・受け入れ基準・契約の変更や、期待挙動そのものを決める議論が要る場合は、このスキルでは修正も設計書の変更もせず、`/dev-feat-spec` に渡す。開発者が期待挙動を決めても、設計書の変更を伴うなら同じである。このスキルで手順 6 へ進むのは、実装の逸脱だけを直すと決まったとき (設計を変えずに済むとき) に限る。

### 6. 修正 (TDD)

`<HARNESS_ROOT>/guidelines/core/tdd.md` と `testing.md` に従う。

1. 手順 1 の回帰テストを `$WT` の修正前の木で実行し、落ちることを確かめる。失敗が症状の再現 (期待結果やアサーションのずれ) によるもので、環境や読み込みの失敗でないことを出力で確かめる。コマンドと出力を `$DIAGNOSIS` に残す。ここで落ちないテストは回帰テストに使えないので、症状を直接固定する形に直す
2. 根本原因を塞ぐ修正を入れる。症状を隠すだけの局所的なガードや既定値の変更ではなく、原因を作っている箇所 (判定・変換・状態遷移・契約の解釈) を直す
3. 手順 4 で「今回直す」とした同じ原因の経路を、同じ変更で直す。「別 issue にするもの」「直さない理由」は触らない
4. 回帰テストと関連するテストを流し、通ることを確かめる。既存のテストの期待値を仕様に合わせて書き換えたり、削除・skip したりしない

修正の結果、手順 5 の停止条件に当たると分かったら、修正を広げずに手順 5 に戻って止まる。

### 7. 再発防止

次の観点から、どの確認がどの条件を検査していなかったかを 1〜2 行で `$DIAGNOSIS` に書く。

- 設計書の受け入れ基準
- 掛け合わせの抜け
- テストの層
- レビューの観点
- 動作確認の経路

既存の原理に穴がはっきりしているときだけ、対策を 1 つ入れる。複数の対策を足さない。テストを優先し、テストで塞ぐなら、そのテストが修正した箇所を通り、バグのときの結果とは違う値を期待していることを、テストとコードを読んで確かめる。

- 対策がハーネス側の規則の変更になる場合は、ハーネスを書き換えず、提案として PR の本文と完了報告に分ける
- 単純な実装ミスで、既存のゲートが正しく動いたなら、対策は入れず、その理由だけを書く

### 8. 検査

修正後、`review-bugfix` と `review-impl` (`focus: all`) を別のコンテキストで並列に起動する。どちらもモデル: opus を明示し、依頼の本文の先頭に `HARNESS_ROOT=<絶対パス>` の 1 行を入れる。完了を待ってから次の手順へ進む。

検査は最大 2 周 (r1・r2) とし、2 周回で high か medium が残れば止まって報告する。

#### r1: 初回の検査

レビューの時点を固定するため、作業ツリーの tree の SHA を `$SCRATCH/tree-r1.txt` に記録する。

```bash
idx=$(mktemp) \
  && cp "$(git -C "$WT" rev-parse --path-format=absolute --git-path index)" "$idx" \
  && GIT_INDEX_FILE="$idx" git -C "$WT" add -A \
  && GIT_INDEX_FILE="$idx" git -C "$WT" write-tree > "$SCRATCH/tree-r1.txt"; rm -f "$idx"
```

同一ターンで 2 体を起動する。

- 説明: `review-bugfix (r1)`、渡す内容:

```
HARNESS_ROOT=<HARNESS_ROOT の絶対パス>
repo_dir: <WT>
base_sha: <BASE_SHA>
symptom: <生の症状の文。issue 番号から始めたときは番号と本文の要約>
diagnosis_path: <SCRATCH>/diagnosis.md
regression_test: <回帰テストのパスとテスト名・実行コマンド>
issue_number: <N>   # issue 番号から始めたときだけ
docs_hint: <分類に使った設計書のパス>   # 任意
report_path: <SCRATCH>/review-bugfix-r1.json
```

- 説明: `review-impl (r1)`、渡す内容:

```
HARNESS_ROOT=<HARNESS_ROOT の絶対パス>
repo_dir: <WT>
base_sha: <BASE_SHA>
focus: all
issue_number: <N>   # issue 番号から始めたときだけ
docs_hint: <手順 3 で読んだ設計書のパス>   # issue 番号が無いとき
report_path: <SCRATCH>/review-impl-r1.json
```

どちらも作業ツリーを書き換えない。結果の JSON を読み、`checked` と `coverage` が埋まり、`report_path` が存在することを確かめる。無い・パースできないときは同じ入力を 1 回だけ再実行し、再失敗なら止まって報告する。

指摘は次のように扱う。

| 指摘 | 扱い |
| --- | --- |
| `high` / `medium` | 修正する。`fix_hint` に従い、`tdd.md` と `testing.md` に沿って回帰テストを維持する |
| `decision` | 修正せず、期待挙動の案を添えて開発者に判断を仰いで止まる |
| `preexisting` | この PR では直さず、完了報告と PR の本文 (または issue のコメント) に残す |

- `high` も `medium` も無ければ手順 9 へ進む
- 修正後、`$SCRATCH/tree-r2.txt` に tree を記録し直す (上のコマンドの出力先だけを変える)
- `review-bugfix` や `review-impl` の指摘で、手順 3 の分類が誤っていたと分かった (設計の穴・要件の誤りなど) ときは、修正を続けず手順 5 に戻って止まる。設計の判断が要るなら `/dev-feat-spec` に渡す

#### r2: 再検査

r1 で `high` か `medium` を直したら、同じターンで 2 体を再起動する。渡す内容は r1 と同じにし、次を足す (review-bugfix と review-impl のどちらも同じ契約で受ける)。`report_path` は r2 のファイルに差し替える。

```
previous_findings_path: <SCRATCH>/review-bugfix-r1.json   # review-impl には review-impl-r1.json を渡す
fix_from_tree: <tree-r1.txt の SHA>
fix_to_tree: <tree-r2.txt の SHA>
report_path: <SCRATCH>/review-bugfix-r2.json   # review-impl は review-impl-r2.json
```

- r2 で `high`・`medium`・`decision` のどれかが残れば、それ以上直さずに止まり、残った指摘・`$DIAGNOSIS`・`$WT` のパスを報告する。PR は作らない
- r2 で `high` と `medium` が 0 件なら手順 9 へ進む

### 9. 検証・承認・PR・merge

#### 検証

最後の変更 (レビュー指摘の修正を含む) の後に、プロジェクトの検証コマンドを `$WT` で流す。コマンドは `$WT` の `docs/design/DESIGN.md`「開発・検証コマンド」とプロジェクトの規約から決め、全テスト・lint・型検査・フォーマット検査を 1 巡する。出力が巨大な検証は `<HARNESS_ROOT>/guidelines/core/orchestration.md`「委譲の判断」に従って haiku に実行だけを委譲し、終了コードとログを自分で確かめる。判定は `<HARNESS_ROOT>/guidelines/core/verification.md` に従い、終了コード・落ちたテスト・警告を確認する。

UI に触れる修正では、実画面でも確かめる。dev server とブラウザ (`chrome-devtools` MCP または Playwright) で変更した画面を操作し、変更の核になる表示と操作が期待どおりで、コンソールエラーが増えていないことを確かめる。このとき、変更の核になる表示と操作の前後のスクリーンショットを `$SCRATCH/evidence-<k>/screens/` に残し、`<HARNESS_ROOT>/skills/workflow-create-pr/references/evidence.md` の形で `$SCRATCH/evidence-<k>/manifest.json` を作る。`<k>` は 1 から始め、検証をやり直すたびに 2、3 と進める。撮り直しは新しいディレクトリに撮り、前に会話に出した画像のパスを上書きしない。同じパスに上書きすると、ブラウザがリロードするまで古い画像を出し続ける。前のディレクトリは、会話に画像を出している間は残し、使わなくなったら消す。E2E に `capture()` があるプロジェクトでは `E2E_EVIDENCE_DIR` を指定して golden path の spec から撮り、無ければ Playwright などで撮る。撮った画像を開き、写っていることを確かめる。UI の変更が無いときは `screens` と `api` を空にし、`note` に理由を書いた manifest を作る。実画面で検査できない範囲があるときは、その範囲と理由を完了報告に書く。

#### 片付ける

検証で起動した dev server と、`chrome-devtools` MCP のブラウザを片付ける。承認を待つ間も起動したままにしない。

- dev server は、自分が起動したプロセスだけを止める
- ページは `list_pages` で開いているものを確かめ、最後の 1 枚を残して `close_page` で閉じる。最後の 1 枚は `close_page` で閉じられない
- ブラウザ本体は MCP サーバーが持つ。`--idleTimeout` を設定している環境では、ツールを呼ばない時間が過ぎると閉じて、次に使うときに開き直る
- Playwright のブラウザは、テストの終了で閉じる

#### 承認を求める

検証が通ったら、コミットと PR の前に、修正の結果を開発者に見せて承認を求める。見せるものは、変更の要約 (症状、根本原因、直した範囲、別 issue にするもの・直さない理由)、検証結果 (流したコマンドと件数、`review-bugfix` と `review-impl` の指摘の有無と周回数)、既知の残骸である。

UI に触れる修正では、`$SCRATCH/evidence-<k>/screens/` のスクリーンショット (最後に撮った k) を操作の順に並べ、各画像の説明のすぐ下に `![画面名と状態](画像の絶対パス)` を置く。各画像の説明には、変更の核になる表示と操作の前後が写っていることを 1 文で書く。UI の変更が無いときは、スクリーンショットが無いこととその理由を書く。

「この内容で PR を作成し、CI が通ったら merge してよいですか?」のように Yes / No で答えられる形で尋ね、答えを得るまで止まる。尋ね方は `<HARNESS_ROOT>/guidelines/core/questions.md` に従い、結果とスクリーンショットは開発者が回答する時点で目に入る場所に置く。コミット・PR の作成・issue へのコメント・merge は、承認を得てから行う。承認されなければ指摘に沿って直し、手順 8 の検査とこの検証をやり直してから、もう一度承認を求める。

#### コミットと PR

1. `<HARNESS_ROOT>/guidelines/core/commit.md` に従って変更をコミットする。subject は `🐛 fix: [BEHAVIORAL] ...` の形にする。コミットの実行は haiku に委譲してよいが、ステージ対象とメッセージの起草は自分で行い、subject を自分で照合する
2. `$SCRATCH/pr-body.md` に PR の本文を書く。症状の文から始めたときは、**issue を作らず**、本文に診断サマリを書く。issue 番号から始めたときは、先頭行に `Closes #<N>` を書き、PR を issue の Development に紐づける。本文には次の 5 つの節を置く。

```markdown
## 症状
<観測したことと期待したこと、再現手順、修正前の木で落ちた回帰テストのコマンドと結果>

## 根本原因
<直接原因・中間原因・根本原因と、ファイル・行・実行結果・原因が入ったコミットの一次証跡。同じ原因が届く経路の一覧>

## 設計との突き合わせ
<実装の逸脱 / 設計の穴 / 設計・要件の誤り の分類と根拠の節名・受け入れ基準・既存テスト>

## 影響と範囲
<利用者への影響と条件、データ破損と修復の有無、今回直したもの・別 issue にするもの・直さない理由>

## 再発防止
<どの確認がどの条件を検査していなかったか、入れた対策 1 つと、そのテストが修正した箇所を固定していると読んだ根拠、または対策が要らない理由>
```

3. PR は必ず Skill ツールで `workflow-create-pr` を起動して作る。`gh pr create` を直接打たない。`--evidence` に手順 9 で作った `$SCRATCH/evidence-<k>/manifest.json` (最後に撮った k) を渡し、次の引数で起動する (非対話モード)。

```
--yes --repo <REPO_SLUG> --repo-dir <WT> --base <DEFAULT> --head <ブランチ名> --title "🐛 fix: [BEHAVIORAL] <症状を要約した平叙文>" --body-file <SCRATCH>/pr-body.md --evidence <SCRATCH>/evidence-<k>/manifest.json
```

最終行が `PR_CREATED <url>` / `PR_UPDATED <url>` なら次へ進む。`PR_FAILED` なら理由を読み、引数の誤りや紐づけの不足は直して 1 回だけ再起動する。直せなければ止まって報告する。PR に画像を添付できたら、PR の本文はアップロード先の URL を参照する。ローカルの画像は使わなくなるので消す。

4. issue 番号から始めたときは、その issue に診断サマリをコメントする。本文の 5 つの節と PR の URL を `$SCRATCH/issue-comment.md` に書き、`gh issue comment <N> --repo "$REPO_SLUG" --body-file "$SCRATCH/issue-comment.md"` で投稿する。issue の状態とラベルは変えない

#### CI ゲートと merge

PR を作ったら、CI があれば pass を待ってから merge する。workflow のファイルがあれば checks の登録を 10 秒おきに最大 12 回待ち、checks が 0 件なら CI なしとする。checks があれば 30 秒おきに引き直し、fail か cancel が出たら止め、全件が pass か skipping になるまで上限 60 分待つ。merge は `gh pr merge <PR> --squash --match-head-commit <手元の HEAD>` で行い、PR の状態が `MERGED` かどうかで判定する。issue の close とラベルの処理は行わない。issue 番号から始めたときは、PR の `Closes #<N>` が merge で issue を close する。

CI が失敗したとき、上限を過ぎても終わらないとき、merge できないときは、merge せずに止まり、PR の URL と CI か merge の状態を報告する。merge が済んだら、「作業場所を用意する」の「終わった後」に従って worktree・ローカルブランチ・`$SCRATCH` を消す。

#### 完了報告

次の 4 点で報告する。

1. 変更の要約: 症状、根本原因、直した範囲、PR の URL (issue 番号から始めたときは、コメントした issue の番号も)
2. 動作確認結果: 流した検証コマンドと件数、実画面で確かめたこと、CI の結果 (checks の有無と結果)、`review-bugfix` と `review-impl` の指摘の有無と周回数
3. 既知の残骸: 別 issue にするもの、直さない理由を付けたもの、確かめきれなかった範囲
4. 次の判断: 設計変更や別 issue の扱いで判断が要るものがあれば、推奨と背景を添える

最後に、後片付けの結果 (止めた dev server、閉じたページ、閉じられずに残ったページ) と、merge の前に止まって `$WT` を残した場合はそのパスを書く。

## 修正完了の条件

- 作業の開始時に手順 1〜9 を計画として登録し、進み具合を更新した
- 修正前の木で落ちる回帰テストがある
- 根本原因の連鎖に一次証跡がある
- 同じ原因の経路を一覧にし、直した・別 issue・直さない理由を書いた
- 再発防止のゲートと対策、または対策が要らない理由を書いた
- 設計の判断が要る不具合は `/dev-feat-spec` に渡し、このスキルで設計書を書き換えていない
- `review-bugfix` と `review-impl` を通し、プロジェクトの検証コマンドが通った
- UI に触れる修正では実画面の証跡のスクリーンショットを残し、`workflow-create-pr` に `--evidence` で渡して PR を作った
- UI に触れる修正では、検証で起動した dev server と `chrome-devtools` MCP のページを片付けた
- 開発者の承認を得てから PR を作成し、CI があれば pass を待って merge した
- PR に診断の 5 項目がある

## 関連

- `dev-feat-spec`: issue 化済みの設計変更を扱う
- `dev-impl-quick`: 原因が自明な 1 ファイルの修正を扱う
- `review-bugfix` (subagent): 診断と修正の検査役
- `review-impl` (subagent): 統合レビュワー
- `workflow-create-pr`: PR の作成と証跡 (`--evidence`) の添付
