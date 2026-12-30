---
name: dev-impl
description: >-
  ready の issue を依存と優先度の順に並べ、issue ごとに create_conversation で実装の会話
  (dev-feat-impl) を作って 管理するオーケストレーター。自分では実装せず、全体の状況・着手順・依存だけを見る。実装のループは
  dev-feat-impl が持つ。 人が手元で起動し、「実装ループを開始」「issue を順に実装して」などで起動する。dev-spec の設計が承認されたときは、同じ会話に預けた実装の指示でこのスキルが始まる。dev-feat-spec の設計では dev-feat-impl が始まる。
allowed-tools: Read, Edit, Write, Glob, Grep, Bash, Agent, Skill, AskUserQuestion
model: opus
argument-hint: '[issue 番号の絞り込み、省略時は ready 全件]'
---
# dev-impl — 実装のオーケストレーター

- 種別: skill (手順書)

`ready` の issue を依存と優先度の順に並べ、issue ごとに実装の会話を作って管理する。自分では実装・レビュー・コミット・マージをしない。実装のループ (implementer → review-impl → 検証 → 証跡 → マージ承認の提示) は `dev-feat-impl` が持つ。

**`<HARNESS_ROOT>`**: このスキルの置き場所 (起動したときに渡される、この SKILL.md があるディレクトリ) の 2 つ上のディレクトリの絶対パスに置き換えて読む。

## 前提を確かめる

```bash
REPO_DIR=$(git rev-parse --show-toplevel)
REPO_SLUG=$(gh repo view --json nameWithOwner -q .nameWithOwner)
DEFAULT=$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name)
git -C "$REPO_DIR" fetch origin
```

作業ログ用のディレクトリを作る: `SCRATCH=<scratchpad>/dev-impl-$(date +%Y%m%d-%H%M%S)`。

## Step 1: 対象を集めて順に並べる

```bash
sh <HARNESS_ROOT>/skills/dev-impl/scripts/next-issues.sh collect "$SCRATCH/issues.tsv" <番号...>
```

`next-issues.sh` の出力 (`start` / `wait` / `cycle` / `unknown` / `badline` / `claimed`) と着手順の規則は、このスクリプトが正本である。`start` の行を上から着手する。`$ARGUMENTS` で番号が指定されていれば、その番号だけを空白区切りで渡す。

## Step 2: issue ごとに実装の会話を作る

作業ディレクトリは会話の作業場所 (worktree かプロジェクトのディレクトリ) である。設計から同じ会話で続いているときは、設計書が会話のブランチにだけあり、子の会話の worktree (既定ブランチの先端から作る) から読めないことがある。設計書が既定ブランチに無いときは、子の会話を作らずに、設計書を既定ブランチへ反映するよう開発者に伝えて止まる。設計の会話のブランチを既定ブランチへ取り込む操作は自分でしない。

`start` の行の issue ごとに、次の順で進める。

1. 依存先がすべて close され、着手できることを確かめる。着手できなければ `wait` として後で見直す。
2. `create_conversation` で実装の会話を作る。題名は issue の題名に `実装 · ` を付けたもの、指示は次の形にする。先頭はハーネスのプラグインの名前を付けたスラッシュコマンド `/harness:dev-feat-impl` にする。

```text
/harness:dev-feat-impl issue #<N> を実装してください。
issue の本文と参照している設計書を読み、issue が無ければ実装せずに終わってください。
```

3. 返ってきた会話の ID と題名を `$SCRATCH/children.tsv` に残す。同じ issue の会話がすでにあれば作り直さない。
4. `sh <HARNESS_ROOT>/skills/dev-impl/scripts/next-issues.sh mark "$SCRATCH/issues.tsv" <番号> started` で担当の印を取る。

## Step 3: 進み具合を見て次へ進む

- 実装の会話がマージ承認の工程に進み、開発者がマージすると issue が close される。`gh issue view <N> --json state` で close を確かめたら、`next-issues.sh mark ... closed` を実行し、依存する issue を次に着手する。
- 実装の会話がエスカレーション (判断待ち) で止まったら、`needs-human` の印を付けて駐車し、次の着手できる issue へ進む。エスカレーションの回答は実装の会話で開発者が行う。
- 進み具合は `list_created_conversations` と issue の状態で確かめる。実装の会話の中身を読んで実装やレビューを代行しない。
- 同じ issue を 2 回着手しない。`$SCRATCH/children.tsv` と担当の印で見分ける。

## Step 4: 最終報告

着手した issue と作った会話の ID、close された issue、待っている issue と依存先、着手できなかった issue (理由つき) を並べる。PR は作らない。マージは開発者がマージ承認の会話で行う。

## 関連

- `dev-feat-impl`: 1 issue を実装する会話。このスキルが作る子の会話で使う
- `dev-feat-spec`: 対話で設計し、`complete_design` で同じ会話に実装の指示を預ける
- `dev-triage`: issue を整理して `needs-design` を付ける
