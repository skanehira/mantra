---
name: dev-feat-spec
description: >-
  機能追加の対話の設計ループ。要望の文を受け取り、開発者に質問しながら設計書を書き、確認点と画面の証跡 (スクリーンショットか動画) を見せて issue
  を作ってよいかを確かめる。答えを得たら、設計書を会話のブランチにコミットし (直前に main の最新を 取り込む)、設計済みの issue
  を作り、complete_design で同じ会話に実装の指示を預け、番が終わると同じ会話で dev-feat-impl
  が始まる。設計モードと直しのモードは持たない。「この機能を一緒に設計して issue にして」などで起動する。`dev-bugfix` が設計の穴を見つけたときも、その会話から読み込まれる。
allowed-tools: Read, Edit, Write, Glob, Grep, Bash, Agent, AskUserQuestion, Skill
argument-hint: <要望の文>
---
# dev-feat-spec — 対話の設計ループ

- 種別: skill (手順書)

開発者が会話で起動し、質問しながら設計書を書いて、確認点を見せて issue を作ってよいかを確かめる。答えを得てから、設計書を会話のブランチにコミットし、設計済みの issue を作り、同じ会話に実装の指示を預ける。

**止まる位置: 手順 6 で確定した設計を見せ、設計と issue の用意を承認してよいという答えを得るまで止まる。手順 1・5 の回答は承認ではない。承認までコミット・push・issue の作成をせず、確認点を事後報告に回さない。承認後に設計書か本文を変える必要が出たら、反映する前に変更点を見せて承認を取り直す。承認を得たら、設計だけの指定が無い限り追加の確認を待たずに手順 9 で実装の指示を預けて番を終える (実装や提出はしない)。**

**`<HARNESS_ROOT>`**: このスキルの置き場所 (起動したときに渡される、この SKILL.md があるディレクトリ) の 2 つ上のディレクトリの絶対パスに置き換えて読む。

## 起動のしかた

引数は要望の文である。引数が無いときと issue 番号や PR 番号だけのときは、要望の文を渡すよう案内して終わる。issue をそのまま実装するときは `/dev-impl`、バグ修正は `/dev-bugfix` を使う。

`dev-bugfix` などの別のスキルから読み込まれたときは、要望の文に診断の結果、期待挙動の案、元の issue 番号が入っている。元の issue 番号があるときは、その issue に設計を書く (手順 8)。診断の結果は、要望の文に書かれたパスのファイルで読む。

## 読むもの

`<HARNESS_ROOT>/skills/dev-triage/references/issue-states.md` と、作業ディレクトリの `AGENTS.md` (無ければ `CLAUDE.md`)、`docs/design/DESIGN.md`、関係する `docs/design/features/` の設計書とコードを読む。`docs/ISSUE_TRIAGE.md` があれば優先する。設計書の書き方と検査は `<HARNESS_ROOT>/skills/dev-spec/references/feature-doc.md` と `design-methods.md`、`overview-doc.md` に従う。特性の抽出とプレイブックの選択は `<HARNESS_ROOT>/skills/dev-spec/references/characteristics.md` に従い、当てはまる特性のプロジェクトのプレイブック (`docs/design/playbooks/<特性>.md`) とハーネスのプレイブック (`<HARNESS_ROOT>/skills/dev-spec/references/playbooks/<特性>.md`) を読む。別のスキルから読み込まれたときは、要望の文に書かれた診断のファイルと、元の issue 番号があるときはその issue の本文とコメント (`gh issue view`) を読む。

## 手順

1. 要望の文と関係する設計書とコードを読み、既存の決定を先に確かめる (ADR・用語集・機能設計書・DESIGN.md「目的とスコープ」)。決めるのに要る点を開発者に質問する。質問は `ask_developer` で渡し、選べる案は `options` に案の名前・選んだときに起きること・推奨を入れる。質問の形は `<HARNESS_ROOT>/guidelines/core/questions.md` に従う。
   - 列や画面を外す、「変わらない」と書く、表示やフォーカスを変えるときは、ADR・用語集・既存の設計書で同じ項目の決定と初期版の範囲を先に読み、食い違いや対象外を整理してから書くか質問する
   - 既存の業務ルールを変えるときは、要件確認表など顧客が確定した回答を読み、変えてよいかを確かめる
   - 新しい処理や配置を決める前に、同じ目的の既存の部品・検証・依存の決まりを探して設計に合わせる (画面の部品と用語は `references/sketch-capture.md`「既存の部品と用語を調べる」)
   - 設計をやり直すよう頼まれたときは、進む前に前回の修正の考慮漏れ・修正漏れを自分で確かめ、必要なら設計の手順に進む
   - 依存先の issue と、同じ名前・契約・設計書・ADR を扱う兄弟の issue があれば、それらの設計も読む (読み方と照合する項目は `<HARNESS_ROOT>/guidelines/core/design.md`「並行する issue の設計をそろえる」)
   - 外部ツール・サービス・SDK の機能・制約・利用規約・料金・契約形態に頼る案や、ライブラリを選ぶ・比べる案は、`<HARNESS_ROOT>/guidelines/core/design.md`「外部の道具・サービスに頼る設計は、動作環境で確かめてから決める」に従う
   - 要望から特性を抽出し、特性のカタログと 2 層のプレイブックから当てはまるプレイブックを選んで読む (`<HARNESS_ROOT>/skills/dev-spec/references/characteristics.md` の手順に従う)。足りない目標値・データ量・同時数・優先度・必須かどうかなど、開発者しか決められないことは、推奨と理由を添えて 1 回にまとめて聞く。プロジェクトのプレイブックが無ければ、ハーネスのプレイブックだけで進める
   - 画面・表示項目・操作を足すときは、案を作る前に `references/sketch-capture.md`「既存の部品と用語を調べる」を行い、流用できる範囲を示してから、既存の部品・見た目の決まり・呼び名に沿った案を出す
   - 画面・表示項目・操作を足すときは、案を作る前に Skill ツールで名前が `ux-heuristics` で終わるスキルを起動して使い勝手を評価し、続けて名前が `frontend-design` で終わるスキルを起動して見た目を作り込む。起動していない案を確認点に出さない。起動のしかたは `<HARNESS_ROOT>/skills/dev-spec/references/ui-sketch.md`「ux-heuristics の起動のしかた」「frontend-design の起動のしかた」に従う。見つからないときは先へ進まず、開発者に確かめる。計画 (`timeline_tasks`) にも案の評価と作り込みを子タスクとして足す
   - 画面・表示項目・操作を足す機能では、PC とスマホの両方の画面がある製品なら、スマホの画面も最初から設計と各案に含める。スマホを除外するときだけ、理由を添えて開発者に確かめる。端末ごとの置き場所と操作も、最初の各案と質問に含める
   - 要望の解釈・範囲・利用者から見える振る舞いに、決まらない複数の案があれば、書き始める前に質問する。UI の文言などの細部は AI が決め、「何を決めたか」に書く
2. 設計書を書き (`dev-spec` の型に従う)、issue の本文を下書きする (ゴール / 設計 / DoD / 非スコープ / 依存。末尾に元の `## 優先度` があれば残す)。元の issue 番号があるときは、その issue の本文を書き直す下書きにする。設計書の「何を作るか」は新しい形で書き、`OVERVIEW.md` があれば該当節を直す。機能設計書には「特性と検証」の節を書き、当てはまる特性の表と当てはまらないと確認した特性を書く (`feature-doc.md`)。受け入れ基準は `USECASES.md` に足し (新しい受け入れ基準や業務ルールの番号は `<HARNESS_ROOT>/guidelines/core/design.md`「並行する issue の設計をそろえる」に従う)、機能設計書の「テスト方針」の表へ写し、E2E の行は `E2E 対象動線:` にも写す。修正方針で足りる要望なら、設計書は書かずに本文に修正方針を書く。不具合の修正を設計するときは、修正した挙動と対になる受け入れ基準 (発生側に対する解消側・減少側) が `USECASES.md` と「テスト方針」の表にあるかを、聞かれる前に確かめ、無ければ足す。
   - 要望が既存のどの UC にも当てはまらないときは、新しい UC (必要なら US も) を足す。次の順で行う:
     - **番号**: 新しい UC の番号は `USECASES.md` の既存の UC の最大の次の番号にする。新しい US の番号は `USER_STORIES.md` の既存の US の最大の次の番号にする。欠番は詰めない。既存の UC・US の番号と見出しは変えない (親 issue のタイトルと受け入れ基準の接頭辞から参照されている)
     - **新しい UC を書く**: `dev-spec` の `references/usecase-template.md` の形 (概要・事前条件・事後条件・正常系フロー・代替フロー・例外フロー・ビジネスルール・受け入れ基準) で `USECASES.md` に書く。フロー・アクター・ビジネスルールは要望と手順 1 の回答から起こし、決まらない点は開発者に質問する。ビジネスルールと細部の挙動は `USECASES.md` の「挙動の方針」から導く (`dev-spec` の `references/behavior-policy.md`「細部を決める」)。ビジネスルールの ID (`BR-<番号>`) は `USECASES.md` の既存の最大の次の番号にする (`BR-001` から振り直さない)
     - **受け入れ基準と新しい US**: 新しい UC の受け入れ基準の各行の先頭に、満たすストーリーの番号を `（US-<番号>）` の形で付ける。書き方と接頭辞の規則は `dev-spec` の `references/usecase-guide.md` に従う。当てはまる既存の US が無ければ、新しい US を足す。形は `dev-spec` の `references/user-story.md` に従い、`#### US-<番号>` の見出し、3 行、`**エピック**` 行を置く。置き場所は `USER_STORIES.md` の Must・Should・Could のいずれかの節にし、優先順位サマリーの件数を直す。優先度と `**エピック**` の値は `USER_STORIES.md` の既存のエピック一覧から選び、開発者に確かめる
     - **書き戻し**: `USER_STORIES.md` の各ストーリーの「実現するユースケース」行に、新しい UC の番号を番号順で足す (`**エピック**` 行の直前、番号順に `, ` 区切り)。新しい UC の受け入れ基準が `（US-<番号>）` で指すストーリーは、既存の US を含めてすべて直す。新しい US の行には、その US を指す UC の番号を書く
     - **被覆チェック**: `<HARNESS_ROOT>/scripts/check-ac-coverage.ts docs/design/USER_STORIES.md docs/design/USECASES.md` を実行し、何も出力せず exit 0 で終わることを確かめる。NG が出たら、NG の種類ごとの直し方 (`dev-spec` の `references/usecase-description.md` 手順 9.2 の表) に従って直す
     - **issue**: このスキルでは新しい UC の親 issue (`tracking`) を作らない。手順 8 が作るのは実装する issue の 1 件だけである
3. 設計書を書き終えたら、検査に出す前に、`<HARNESS_ROOT>/guidelines/core/references/doc-formats/design-doc.md`「整合性の仕掛け」の 4 に従い、同じ事柄を述べる箇所 (要約・受け入れ基準・例外の記述・一覧・DoD の検索条件) を設計書全体で照合し、食い違いは自分で直す。あわせて `<HARNESS_ROOT>/guidelines/core/design.md`「並行する issue の設計をそろえる」に従い、依存先と兄弟の issue の設計をもう一度読んで照合し、食い違いを直しておく。
4. 別のコンテキストで検査する。`general-purpose` subagent をモデル opus を明示して 1 本起動する。変えた設計書・issue 本文の下書き・`OVERVIEW.md` と、変えた場合は `USECASES.md`・`USER_STORIES.md`、`feature-doc.md`・`overview-doc.md`・`usecase-template.md` を渡す。観点は、落とし漏れ・テスト方針の漏れ (設計で決めた振る舞い・境界・不変条件を確かめるテストがテスト方針の表にあるか)・矛盾・参照切れ・エッジケース・UI の決定の両立と画面からの到達・既存実装との整合・確認点の網羅・人が読む文章・画面の画像である。外部の道具・サービスに頼る記述は、`<HARNESS_ROOT>/guidelines/core/design.md`「外部の道具・サービスに頼る設計は、動作環境で確かめてから決める」の前提 (動作環境での確認・出典と確認日・確かめた範囲・契約の有無) を満たすかも見る。特性と検証では、特性の抽出、プレイブックの参照、検証の条件・手順・合格の基準があるかを見る。画面を変える設計では、`ux-heuristics` と `frontend-design` を Skill ツールで起動したかも見る。起動したスキル名を渡し、起動していない、または見つからないまま進めた場合は high とする。新しい UC・US を足したときは、次を見る。既存の UC・US の番号と見出しが変わっていないか (`git diff` で確かめる)。新しい UC が `usecase-template.md` の形を満たし、受け入れ基準の接頭辞と「実現するユースケース」行が一致しているか。high が無くなるまで直して検査し直す (最大 2 周。残ったら止まって開発者に伝える)。直したら `<HARNESS_ROOT>/guidelines/core/verification.md`「7.」の指摘ごとの確認をしてから、`<HARNESS_ROOT>/guidelines/core/design.md`「直したら確認レビューを回す」に従い確認レビューを回す。
   あわせて `overview-check.sh`・`placement-check.sh`・`state-table-check.sh`・`doc_check.py`・`yomiyasu_lint.py` と `<HARNESS_ROOT>/scripts/check-ac-coverage.ts docs/design/USER_STORIES.md docs/design/USECASES.md` を実行し、指摘を無くす。
5. 「何を決めたか」と確認点を会話に出す。確認点は `questions.md` に当たる分岐だけを多くても 3 問に絞り、`ask_developer` の `questions` に 1 問ずつ渡す。`references/templates.md` の確認点の型に従い、質問の文に何を決めてほしいかと背景を書き、`options` に案の名前と選んだときに起きること・`recommended` を入れる (記号と「推奨」の印は画面が付ける)。特性と検証の確認点には、目標値・計測の条件・達成できないときの扱い・参照したプレイブックを含める。画面を変える案を出す前に、`references/sketch-capture.md`「会話で UI/UX を提案する」を読む。既存の `UI_SKETCH.html` には設計に採る案だけを反映する。UI/UX の確認点ごとに操作と結果を説明し、該当する画面の証跡を添える。媒体は `<HARNESS_ROOT>/guidelines/core/verification.md`「証跡の媒体」に従い、撮り方は `references/sketch-capture.md` の手順で行う。画像と動画のフレームは Read で開いて確かめてから渡す。質問ツールに画像の欄があるとき (mantra の `ask_developer`) は質問か選択肢の `images` に渡し、欄が無いときは `![説明](絶対パス)` をツールを呼ぶ前の本文に書く。動画では alt が使われないので、直前に何が起きるかを 1 文で書く。撮り直しは別のファイル名で撮る。状態機械の表を変えたときは結果の表も出す。
6. 確定した設計を承認し、issue を用意してよいか (元の issue 番号があるときは、その本文を書き直してよいか) を尋ねる。`ask_developer` の質問の文には、手順 1・5 の回答は設計の承認ではないことと、承認すると同じ会話で実装を始めること (今の番が終わったら、預けた指示で実装が始まること) を書く。選択肢は「承認する」「承認しない」の 2 件にし、「承認する」を推奨にする。答えを得るまで止まる。この答えを手順 9 の `approval_seq` に使う。
7. 入れる直前に既定ブランチの最新を取り込み、別の設計と衝突しないかを確かめる。`git merge --autostash main` (既定ブランチ名はリポジトリに合わせる) を実行し、衝突すれば解す。設計書か本文を変える必要が出たら手順 6 の止まる位置に従う。設計書を書き直したときは、書き直した形でもう一度検査する (`<HARNESS_ROOT>/guidelines/core/design.md`「並行する issue の設計をそろえる」)。さらに `<HARNESS_ROOT>/guidelines/core/design.md`「直したら確認レビューを回す」に従い、確認レビューを回してから報告する。そのうえで設計書を会話のブランチに Conventional Commit (`📝 docs: [BEHAVIORAL] ...`) でコミットする。PR は作らず、push もしない。
8. issue を作る。元の issue 番号があるときは、新しい issue を作らず、その issue の本文を設計で書き直し、状態のラベル (`needs-design`・`needs-human` など) を外して `ready` を付ける。実装のマージで元の issue を閉じるためである。無いときは、プロジェクトの指示に従い、指示が無く GitHub で管理するなら `gh issue create` で作り、`ready` を付ける。開発者が会話で設計を承認したので、`ready` の意味 (人が設計を承認した印) に合う。
9. アプリの追加の指示に `complete_design` の指示があるときは、報告の前に設計の完了を知らせる。開発者が設計を承認し (手順 6 で「承認する」と答えた発言があること。選択肢や確認点への回答だけでは承認に当たらない)、検査が成功し、設計書がコミットされ、issue を用意したことを確かめる。そのうえで、設計だけの指定が無い限り追加の確認を待たずに `mode=implement` で呼び、設計完了だけで止まらない。承認の発言が無いときと、読むツールの失敗で承認の発言を確かめられないときは、`mode=implement` で呼ばず、手順 6 の問いを出す。`mode=design_only` は開発者が設計だけを指定したときだけ使う。
   - 引数は `approval_seq` (手順 6 で承認した発言の番号)、`skill` (実装スキル `dev-feat-impl`。接頭辞を付けない。開発者に実装スキルを尋ねず、設計スキルと対になる実装スキルを選んで渡す)、`subject`、`base_commit` (コミットした HEAD)、`documents` (設計書のパス)、`issues`、`requirements` を渡す
   - `skill` はランナーが設計に使ったスキルと突き合わせ、設計スキルの起動記録が無い会話ではこの値を使う。`skill_source` は渡さない
   - 成功したら結果を読み、実装の指示がこの会話に預けられたことを報告して、番を終える。実装は、今の番が終わると同じ会話に届く実装の指示で始まる。この番では実装や変更の提出まで進めない
   - 失敗したら理由を直して呼び直す。追加の指示が無い環境では呼ばずに報告して終わり、同じ会話で実装に進まない
10. issue の番号 (元の issue を書き直したときはその番号)、設計書のコミット、検査の件数、預けた実装の指示 (対象と実装スキル) を報告する。

## 関連

- `dev-bugfix`: 設計が必要と分かった不具合を、診断の結果とともにこのスキルに引き継ぐ
- `dev-triage`: 未整理の issue を採点して `needs-design` にする。このスキルは人が `needs-design` の issue を会話で設計するときにも使う
- `/dev-spec`: 新規開発の初期段階 (ユーザーストーリーから作る)
- `/dev-impl`: ready の issue を並べて実装の会話を作るオーケストレーター
- `dev-feat-impl`: 同じ会話の実装の番で使うスキル
