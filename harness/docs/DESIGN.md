# harness の設計

- 種別: 設計方針書
- 読み手: ハーネスを直す人と、ハーネスを読み込む側 (mantra のランナー) を直す人

## 目的

開発の流れに使うスキル・subagent・規約を、mantra のリポジトリの `harness/` に原本だけで置く。ハーネスは mantra 専用で、端末の CLI には入れない。会話の AI だけが使う。

決定: ハーネスは mantra のリポジトリに置き、原本だけを持つ
理由: アプリがハーネスの置き場所を前提にでき、取得・版の管理・番ごとの記録が要らない。会話を開くたびに、作業ツリーのハーネスをそのまま渡せる
採らなかった案: ハーネスを別のリポジトリに置き、版を選んで取り込む (取得と版の管理が増え、改善案の反映先も分かれる)

## 名前

プラグインの名前は `harness` に固定する。

| 使う場所 | 書き方 |
| --- | --- |
| Claude Code と Codex でのスキルの名前 | `harness:<スキル名>` (例: `harness:dev-impl`) |
| Claude Code での subagent の名前 | `harness:<subagent 名>` |
| Codex での subagent の名前 | 設定の `agents.<名前>` |
| `plugin.json` の名前 | `harness` |

## 置くもの

| 種類 | 置くもの |
| --- | --- |
| スキル (24 本) | 開発の流れの 18 本と、アプリの雛形づくりと設計の 3 本、ハーネスの動作確認用の `utility-harness-smoke`、スキルを作ってレビューするための 2 本 |
| subagent (5 本) | `dev-impl-implementer`、`review-impl`、`review-bugfix`、`tech-investigation`、`harness-smoke-agent` |
| 規約 | `guidelines/core/`、`guidelines/backend/`、`guidelines/frontend/` |
| スクリプト | `scripts/` の共通スクリプト (`check-ac-coverage.ts`、`flow-capture.cjs`、`playwright-env.sh`) とそのテスト |
| 生成と確認の道具 | `tools/build-codex-agents.ts`。配らない |
| 文書 | `README.md`、`docs/DESIGN.md`、`AGENTS.md`、`LICENSE`、`LICENSE-yomiyasu` |

## ディレクトリ構成

手で書く原本はすべてハーネスのディレクトリの直下に置き、Claude Code がそのままプラグインとして読める形にする。

```text
harness/
├── .claude-plugin/plugin.json  # プラグインの定義。name: harness
├── skills/<スキル名>/SKILL.md
├── agents/<subagent 名>.md
├── codex-agents/<subagent 名>.toml  # 生成物。agents/*.md から作る
├── guidelines/
├── scripts/
├── tools/build-codex-agents.ts  # codex-agents を作る
├── docs/DESIGN.md
├── AGENTS.md
├── README.md
├── LICENSE
└── LICENSE-yomiyasu
```

- 手で直すのは原本 (`skills/`・`agents/*.md`・`guidelines/`・`scripts/`・`tools/build-codex-agents.ts`・`.claude-plugin/plugin.json`) だけである
- スキルと subagent の frontmatter は Claude Code の形式で書く
- ランタイムごとのディレクトリ (`claude/`・`codex/` など) や rulesync は持たない
- `codex-agents/` は生成物なので、変更の単位にしない

## 原本と Codex 用のサブエージェントの生成物

Codex はサブエージェントの定義に TOML を読む。md の定義を原本として置き、Codex 用の TOML はスクリプトで原本から作ってコミットする。

- 生成物は `codex-agents/<subagent 名>.toml` に置く。`tools/build-codex-agents.ts` が `agents/*.md` から作る
- TOML は `name` (frontmatter の `name`)、`description` (frontmatter の `description`)、`developer_instructions` (本文) を持つ
- `deno run -A harness/tools/build-codex-agents.ts` で作る。`--check` を付けると、作った結果とコミットしたファイルが一致するかを確かめ、違えば終了コード 1 で終わる
- 原本の md が読めないか、`name` か `description` が無いときは、理由を出して終了コード 1 で終わる
- 原本を直したら生成を実行し、生成物も同じコミットに入れる。push の前に `--check` を通す (`lefthook.yml` の pre-push でも流す)
- `harness/deno.json` で lock ファイルを作らない。生成のコマンドが作業ツリーに余計なファイルを残さないためである

## ファイルの参照

スキル・subagent・規約から同じハーネスのファイルを読むとき、スクリプトを実行するときは、`<HARNESS_ROOT>/<パス>` で書く。`<HARNESS_ROOT>` は `harness/` のルートの絶対パスである。

| 読む側 | `<HARNESS_ROOT>` の決め方 |
| --- | --- |
| スキル | 起動したときに渡される SKILL.md のディレクトリの 2 つ上。各 SKILL.md の冒頭にこの決め方を書く |
| subagent | 起動したスキルが、依頼の本文の先頭に `HARNESS_ROOT=<絶対パス>` の 1 行を入れる。各 subagent の定義の冒頭に、この行を読むことと、無ければ止まることを書く |
| 規約 | 規約を読んだスキルか subagent が持っている値を使う |

例: `dev-impl` が commit の規約を読むときは `<HARNESS_ROOT>/guidelines/core/commit.md` と書く。

スキルと subagent を名前で起動するときは、`dev-impl` や `review-impl` のように接頭辞の無い名前で書く。Claude Code と Codex では、プラグインの名前の付いた `harness:<名前>` に読み替えて起動する。Codex の subagent は、設定の `agents.<名前>` の名前で起動する。

## 会話の AI への渡し方

ランナーは、会話の実行を開くたびに、アプリのリポジトリの作業ツリーにある `harness/` をハーネスとして渡す。渡し方の正本は mantra の `docs/design/features/harness.md`「実行に渡すもの」である。

- Claude Code には `options.plugins` で `harness/` をローカルのプラグインとして渡す
- Codex には `skills/extraRoots/set` で `harness/` を渡し、`agents.<名前>.config_file` で `harness/codex-agents/<名前>.toml` を渡す
- スキルの名前の付け方は、実行ごとの追加の指示で伝える
- 端末の CLI にはハーネスのプラグインを入れない
- 版は記録しない。会話の途中でハーネスが変わると、後に読み込むファイルは新しい中身になる

## 改善を書き込む先

ハーネスを直す改善案は、mantra のアプリが `harness/` の中 (生成物の `harness/codex-agents/` を除く) だけを直し、mantra の main に直でコミットする。反映のときに生成物を作り直して同じコミットに入れる。手順は mantra の `docs/design/features/improvements.md`「反映の手順」が正本である。

## 依存

- deno: `tools/build-codex-agents.ts` と `scripts/` の TypeScript を動かす
- python3: `workflow-doc-write` の検査と `yomiyasu` のリンターが使う
