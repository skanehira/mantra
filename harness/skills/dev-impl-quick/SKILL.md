---
name: dev-impl-quick
description: >-
  軽量実装ループ。設計 docs 不要で、依頼文または簡易タスクリストを入力に、タスクごとに直営 TDD → テストゲート → review-impl
  (focus: tests のテスト品質レビュー) → コミットを回す。意味のないテスト (トートロジー・実装詳細依存)
  の検出に観点を絞り、テスト品質以外の観点・進捗ログ・レポート生成は持たない。「軽く実装して」「サクッと直して」「まとめて修正して」「docs
  なしで一括実装」「dev-impl だと重すぎるタスク」などで起動。大きい機能・新規プロダクトは /dev-spec → /dev-impl を使う。
allowed-tools: >-
  Read, Edit, Write, Glob, Grep, Bash, Agent, TaskCreate, TaskUpdate,
  AskUserQuestion
model: opus
argument-hint: 依頼内容 (省略時は直前の会話のタスクを対象)
---
# dev-impl-quick — 軽量実装ループ

設計 docs (DESIGN.md 等) と GitHub issue を前提にしない、依頼文をそのまま入力にできる薄い実装ループ。`dev-impl` が持つ issue 起点の進行 (issue コメントでの進捗記録・PR 作成と merge・worktree での並列実行)・`review-impl` の 4 項目統合レビュー (`focus: all`) は持たない。TDD の RED→GREEN→REFACTOR 順序はメインループが `<HARNESS_ROOT>/guidelines/core/tdd.md` に従い自律遵守する。

順序を守っても「テストは通るが意味がない (トートロジー・実装詳細への依存)」は起きうる。これはメインループが自分で書いたテストを自己レビューしても見逃しやすいため、タスクごとに `review-impl` subagent (fresh context、`focus: tests`) を 1 観点だけ都度起動して検証する。

**`<HARNESS_ROOT>`**: このスキルの置き場所 (起動したときに渡される、この SKILL.md があるディレクトリ) の 2 つ上のディレクトリの絶対パスに置き換えて読む。ほかのエージェントへの指示文にパスを書くときも、`<HARNESS_ROOT>` を絶対パスに置き換えて書く。ハーネスの subagent (dev-impl-implementer・review-impl・tech-investigation) を起動するときは、依頼の本文の先頭に `HARNESS_ROOT=<その絶対パス>` の 1 行を入れる。

## モデル方針

本スキルの actor は frontmatter で `model: opus` を指定している。検証器の `review-impl` subagent は起動時に **`model: opus` を明示**する (原則: 実行器のモデル ≤ 検証器のモデル。`skills/README.md`「モデル方針」参照)。

## いつ使うか

- 1〜数件のタスクをまとめて委任されたが、DESIGN.md 等の設計 docs は無い/不要な規模
- `/dev-impl` を起動するには前提ドキュメントの準備コストが見合わない中小タスク

大きい機能・新規プロダクトは `/dev-spec` → 承認ゲート → `/dev-impl` を使う (`skills/README.md` の規模別入口を参照)。

## 入力

`$ARGUMENTS` の依頼文、または箇条書きタスクリストをそのまま入力とする。docs ディレクトリは不要。ゴールと検証手段が依頼から自明でない場合のみ、着手前に 1 回確認する (自律モード・一括委任時は CLAUDE.md「エスカレーション」の自律モードに従い、選択と根拠を明示して前進する)。

## ステップ

1. **タスク分解と見える化**: 依頼をタスク単位に分解してタスクリストに登録する
2. **1 件ずつ実装**: タスクを進行中にし、メインループ直営で TDD 実装する (RED→GREEN→REFACTOR の順序は自律遵守するため、着手前にセッション未読なら `<HARNESS_ROOT>/guidelines/core/tdd.md` / `design.md` / `testing.md` を Read する)。TDD を適用しない判断 (typo 修正・宣言的 config 変更など) をした場合は理由を出力に明示する
3. **テストゲート**: 関連テストを Bash で実行し exit code で green を確認する。テストの削除・skip・弱体化によるゲート通過は禁止 — やむを得ない場合は理由を明示してユーザーに判断を仰ぐ。`<HARNESS_ROOT>/agents/review-impl.md`「テストの弱体化」が弱体化に数えない削除は、ここでいう削除に当たらない。UI の表示や操作を変えたタスクでは、ビルド・lint・単体テストに加えて、実画面 (dev server とブラウザ。Playwright で操作してもよい) で主要な操作を行い、変更の核になる表示が出ることを確かめる。確かめられなければ完了扱いにしない。完了報告の「動作確認結果」に、確かめていないことと理由を書き、ユーザーの判断を仰ぐ
4. **review-impl (テスト品質レビュー)**: テスト green 後、サブエージェント `review-impl` を `model: opus` 明示で起動する。prompt には `HARNESS_ROOT=<HARNESS_ROOT の絶対パス>` の行と `repo_dir` / `base_sha` (タスク開始時の HEAD) / `focus: tests` / `report_path` (例: `/tmp/review-impl-<task>.json`。findings 本体はこのファイルに書かれ、最終メッセージはパスと件数だけを返す契約) を含める (入出力契約は `agents/review-impl.md` が正本)。findings JSON を読んだら、周回ごとに 1 回、`mcp__mantra__report_review_findings` に `findings` 配列をそのまま渡して呼ぶ。`severity` を問わずすべての指摘を渡し、指摘が 0 件なら呼ばない。このツールが無い環境 (mantra の外) では呼ばない。レビューの前後で `git status --porcelain` と `git diff` の出力を比べ、レビューがファイルを変えていないことを確かめる。変わっていれば元に戻す。high と medium の finding があればメインループで直接 self-fix し、ステップ 3 に戻る (この往復も次項の失敗カウントに含める)。`decision` は直さずにユーザーに聞き、`preexisting` は直さずに完了報告で伝える。finding が無ければ次へ
5. **コミット**: review-impl 通過後、そのタスク単位で `<HARNESS_ROOT>/guidelines/core/commit.md` 準拠のコミットを作成する (push はしない)
6. **タスクを完了にして次のタスクへ**: 全タスク消化まで 1〜5 を繰り返す
7. **停止条件**: 同一タスクでステップ 3〜4 の同一アプローチが 2 回失敗したら戦略を変える、3 回失敗したら詰まっている箇所を具体化してユーザーにエスカレーションする。破壊的・不可逆操作 (force push・削除・外部公開) は必ず停止して確認する

## 完了報告

次の 4 点で報告する: 変更の要約 / 動作確認結果 (テスト件数・review-impl の finding 有無・実機確認) / 既知の残骸 (未対応・スコープ外) / 次にユーザがする決定。テスト品質以外も含めた全項目レビュー (focus: all) が必要そうであれば、末尾で `/workflow-review` の手動起動を案内する (自動では起動しない)。
