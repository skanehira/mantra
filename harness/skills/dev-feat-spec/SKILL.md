---
name: dev-feat-spec
description: >-
  機能追加の対話の設計ループ。要望の文を受け取り、開発者に質問しながら設計書を書き、確認点と画面の証跡 (スクリーンショットか動画) を見せて issue
  を作ってよいかを確かめる。答えを得たら、設計書を会話のブランチにコミットし (直前に main の最新を 取り込む)、設計済みの issue
  を作り、complete_design で同じ worktree とブランチを新しい dev-feat-impl の会話へ
  渡す。設計モードと直しのモードは持たない。「この機能を一緒に設計して issue にして」などで起動する。`dev-bugfix` が設計の穴を見つけたときも、その会話から読み込まれる。
allowed-tools: Read, Edit, Write, Glob, Grep, Bash, Agent, AskUserQuestion, Skill
argument-hint: <要望の文>
---
# dev-feat-spec — 対話の設計ループ

- 種別: skill (手順書)

開発者が会話で起動し、質問しながら設計書を書いて、確認点を見せて issue を作ってよいかを確かめる。答えを得てから、設計書を会話のブランチにコミットし、設計済みの issue を作り、実装の会話へ渡す。

**止まる位置: 確認点を見せ (手順 4)、issue を作ってよいという答えを得る (手順 5) までは止まる。それまでコミットも issue の作成もしない。確認点を事後報告に回さない。答えを得た後に設計書か本文を変える必要が出たら、反映する前に変更点を見せて答えを取り直す。答えを得たら、設計だけの指定が無い限り追加の確認を待たずに手順 8 で実装の会話へ渡し、設計完了だけで止まらない。**

**`<HARNESS_ROOT>`**: このスキルの置き場所 (起動したときに渡される、この SKILL.md があるディレクトリ) の 2 つ上のディレクトリの絶対パスに置き換えて読む。

## 起動のしかた

引数は要望の文である。引数が無いときと issue 番号や PR 番号だけのときは、要望の文を渡すよう案内して終わる。issue をそのまま実装するときは `/dev-impl`、バグ修正は `/dev-bugfix` を使う。

`dev-bugfix` などの別のスキルから読み込まれたときは、要望の文に診断の結果、期待挙動の案、元の issue 番号が入っている。元の issue 番号があるときは、その issue に設計を書く (手順 7)。診断の結果は、要望の文に書かれたパスのファイルで読む。

## 読むもの

`<HARNESS_ROOT>/skills/dev-triage/references/issue-states.md` と、作業ディレクトリの `AGENTS.md` (無ければ `CLAUDE.md`)、`docs/design/DESIGN.md`、関係する `docs/design/features/` の設計書とコードを読む。`docs/ISSUE_TRIAGE.md` があれば優先する。設計書の書き方と検査は `<HARNESS_ROOT>/skills/dev-spec/references/feature-doc.md` と `design-methods.md`、`overview-doc.md` に従う。特性の抽出とプレイブックの選択は `<HARNESS_ROOT>/skills/dev-spec/references/characteristics.md` に従い、当てはまる特性のプロジェクトのプレイブック (`docs/design/playbooks/<特性>.md`) とハーネスのプレイブック (`<HARNESS_ROOT>/skills/dev-spec/references/playbooks/<特性>.md`) を読む。別のスキルから読み込まれたときは、要望の文に書かれた診断のファイルと、元の issue 番号があるときはその issue の本文とコメント (`gh issue view`) を読む。

## 手順

1. 要望の文と関係する設計書とコードを読み、既存の決定を先に確かめる (ADR・用語集・機能設計書・DESIGN.md「目的とスコープ」)。決めるのに要る点を開発者に質問する。質問は `ask_developer` で渡し、選べる案は `options` に案の名前・選んだときに起きること・推奨を入れる。質問の形は `<HARNESS_ROOT>/guidelines/core/questions.md` に従う。
   - 依存先の issue と、同じ名前・契約・設計書・ADR を扱う兄弟の issue があれば、それらの設計も読む (読み方と照合する項目は `<HARNESS_ROOT>/guidelines/core/design.md`「並行する issue の設計をそろえる」)
   - 要望から特性を抽出し、特性のカタログと 2 層のプレイブックから当てはまるプレイブックを選んで読む (`<HARNESS_ROOT>/skills/dev-spec/references/characteristics.md` の手順に従う)。足りない目標値・データ量・同時数・優先度・必須かどうかなど、開発者しか決められないことは、推奨と理由を添えて 1 回にまとめて聞く。プロジェクトのプレイブックが無ければ、ハーネスのプレイブックだけで進める
   - 画面・表示項目・操作を足すときは、案を作る前に `references/sketch-capture.md`「既存の部品と用語を調べる」を行い、流用できる範囲を示してから、既存の部品・見た目の決まり・呼び名に沿った案を出す
   - 画面・表示項目・操作を足すときは、案を作る前に Skill ツールで名前が `ux-heuristics` で終わるスキルを起動して使い勝手を評価し、続けて名前が `frontend-design` で終わるスキルを起動して見た目を作り込む。起動していない案を確認点に出さない。起動のしかたは `<HARNESS_ROOT>/skills/dev-spec/references/ui-sketch.md`「ux-heuristics の起動のしかた」「frontend-design の起動のしかた」に従う。見つからないときは黙って進めず、開発者に伝える。計画 (`timeline_tasks`) にも案の評価と作り込みを子タスクとして足す
   - 画面・表示項目・操作を足す機能では、PC とスマホの両方の画面がある製品なら、スマホの画面も最初から設計と各案に含める。スマホを除外するときだけ、理由を添えて開発者に確かめる。端末ごとの置き場所と操作も、最初の各案と質問に含める
   - 要望の解釈・範囲・利用者から見える振る舞いに、決まらない複数の案があれば、書き始める前に質問する。UI の文言などの細部は AI が決め、「何を決めたか」に書く
2. 設計書を書き (`dev-spec` の型に従う)、issue の本文を下書きする (ゴール / 設計 / DoD / 非スコープ / 依存。末尾に元の `## 優先度` があれば残す)。元の issue 番号があるときは、その issue の本文を書き直す下書きにする。設計書の「何を作るか」は新しい形で書き、`OVERVIEW.md` があれば該当節を直す。機能設計書には「特性と検証」の節を書き、当てはまる特性の表と当てはまらないと確認した特性を書く (`feature-doc.md`)。受け入れ基準は `USECASES.md` に足し、機能設計書の「テスト方針」の表へ写し、E2E の行は `E2E 対象動線:` にも写す。修正方針で足りる要望なら、設計書は書かずに本文に修正方針を書く。不具合の修正を設計するときは、修正した挙動と対になる受け入れ基準 (発生側に対する解消側・減少側) が `USECASES.md` と「テスト方針」の表にあるかを、聞かれる前に確かめ、無ければ足す。
3. 設計書を書き終えたら、検査に出す前に、`<HARNESS_ROOT>/guidelines/core/references/doc-formats/design-doc.md`「整合性の仕掛け」の 4 に従い、同じ事柄を述べる箇所 (要約・受け入れ基準・例外の記述・一覧・DoD の検索条件) を設計書全体で照合し、食い違いは自分で直す。あわせて `<HARNESS_ROOT>/guidelines/core/design.md`「並行する issue の設計をそろえる」に従い、依存先と兄弟の issue の設計をもう一度読んで照合し、食い違いを直しておく。
4. 別のコンテキストで検査する。`general-purpose` subagent をモデル opus を明示して 1 本起動し、変えた設計書・issue 本文の下書き・`OVERVIEW.md` と、`feature-doc.md`・`overview-doc.md` を渡す。観点は、落とし漏れ・矛盾・参照切れ・エッジケース・既存実装との整合・確認点の網羅・人が読む文章・画面の画像である。特性と検証では、特性の抽出、プレイブックの参照、検証の条件・手順・合格の基準があるかを見る。画面を変える設計では、`ux-heuristics` と `frontend-design` を Skill ツールで起動したかも見る。起動したスキル名を渡し、起動していない、または見つからないまま進めた場合は high とする。high が無くなるまで直して検査し直す (最大 2 周。残ったら止まって開発者に伝える)。
   あわせて `overview-check.sh`・`placement-check.sh`・`state-table-check.sh`・`doc_check.py`・`yomiyasu_lint.py` を実行し、指摘を無くす。
4. 「何を決めたか」と確認点を会話に出す。確認点は `questions.md` に当たる分岐だけを多くても 3 問に絞り、`ask_developer` の `questions` に 1 問ずつ渡す。`references/templates.md` の確認点の型に従い、質問の文に何を決めてほしいかと背景を書き、`options` に案の名前と選んだときに起きること・`recommended` を入れる (記号と「推奨」の印は画面が付ける)。特性と検証の確認点には、目標値・計測の条件・達成できないときの扱い・参照したプレイブックを含める。画面を変える案を出す前に、`references/sketch-capture.md`「会話で UI/UX を提案する」を読む。既存の `UI_SKETCH.html` には設計に採る案だけを反映する。UI/UX の確認点ごとに操作と結果を説明し、該当する画面の証跡を添える。媒体は `<HARNESS_ROOT>/guidelines/core/verification.md`「証跡の媒体」に従い、撮り方は `references/sketch-capture.md` の手順で行う。画像と動画のフレームは Read で開いて確かめてから渡す。質問ツールに画像の欄があるとき (mantra の `ask_developer`) は質問か選択肢の `images` に渡し、欄が無いときは `![説明](絶対パス)` をツールを呼ぶ前の本文に書く。動画では alt が使われないので、直前に何が起きるかを 1 文で書く。撮り直しは別のファイル名で撮る。状態機械の表を変えたときは結果の表も出す。
5. issue を用意してよいか (元の issue 番号があるときは、その本文を書き直してよいか) を尋ねる。`ask_developer` の選択肢は「はい」「いいえ」の 2 件にし、「はい」を推奨にする。答えを得るまで止まる。
6. 入れる直前に既定ブランチの最新を取り込み、別の設計と衝突しないかを確かめる。`git merge --autostash main` (既定ブランチ名はリポジトリに合わせる) を実行し、衝突すれば解す。設計書か本文を変える必要が出たら手順 4 の止まる位置に従う。設計書を書き直したときは、書き直した形でもう一度検査する (`<HARNESS_ROOT>/guidelines/core/design.md`「並行する issue の設計をそろえる」)。そのうえで設計書を会話のブランチに Conventional Commit (`📝 docs: [BEHAVIORAL] ...`) でコミットする。PR は作らず、push もしない。
7. issue を作る。元の issue 番号があるときは、新しい issue を作らず、その issue の本文を設計で書き直し、状態のラベル (`needs-design`・`needs-human` など) を外して `ready` を付ける。実装のマージで元の issue を閉じるためである。無いときは、プロジェクトの指示に従い、指示が無く GitHub で管理するなら `gh issue create` で作り、`ready` を付ける。開発者が会話で設計を承認したので、`ready` の意味 (人が設計を承認した印) に合う。
8. アプリの追加の指示に `complete_design` の指示があるときは、報告の前に設計の完了を知らせる。開発者が設計を承認し、検査が成功し、設計書がコミットされ、issue を用意したことを確かめてから、設計だけの指定が無い限り追加の確認を待たずに `mode=implement` で呼び、設計完了だけで止まらない。`mode=design_only` は開発者が設計だけを指定したときだけ使う。引数は `approval_seq` (承認した発言の番号)、`skill` (実装スキル `dev-feat-impl`。接頭辞を付けない。開発者に実装スキルを尋ねず、設計スキルと対になる実装スキルを選んで渡す)、`subject`、`base_commit` (コミットした HEAD)、`documents` (設計書のパス)、`issues`、`requirements` を渡す。`skill` はランナーが設計に使ったスキルと突き合わせ、設計スキルの起動記録が無い会話ではこの値を使う。`skill_source` は渡さない。成功したら結果を読み、返ってきた実装の会話の題名と ID を報告に含める。失敗したら理由を直して呼び直す。追加の指示が無い環境では呼ばずに報告して終わる。
9. issue の番号 (元の issue を書き直したときはその番号)、設計書のコミット、検査の件数、実装の会話の題名と ID を報告する。

## 関連

- `dev-bugfix`: 設計が必要と分かった不具合を、診断の結果とともにこのスキルに引き継ぐ
- `dev-triage`: 未整理の issue を採点して `needs-design` にする。このスキルは人が `needs-design` の issue を会話で設計するときにも使う
- `/dev-spec`: 新規開発の初期段階 (ユーザーストーリーから作る)
- `/dev-impl`: ready の issue を並べて実装の会話を作るオーケストレーター
- `dev-feat-impl`: 実装の会話のスキル
