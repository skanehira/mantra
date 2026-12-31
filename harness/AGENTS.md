# Repository Guidelines

- 種別: 開発者向けガイド

## 構成と編集先

ハーネスは、mantra のリポジトリの `harness/` に原本だけを置く Claude Code のプラグインである。構成と決まりは [docs/DESIGN.md](docs/DESIGN.md) にある。

手で直すのは、次の原本だけである。`codex-agents/` の TOML は生成物なので、手で直さずに作り直す。

| 変更する内容 | 編集先 |
| --- | --- |
| スキルの手順と入出力 | `skills/<名前>/SKILL.md`。資料は同階層の `references/`、テンプレートは `assets/` |
| subagent の指示 | `agents/<名前>.md` |
| 共通の規約 | `guidelines/core/` |
| スキルと subagent が実行するスクリプト | `scripts/` |
| Codex 用の subagent の TOML を作る道具 | `tools/build-codex-agents.ts` |
| プラグインの定義 | `.claude-plugin/plugin.json` |

subagent の原本 (`agents/*.md`) を直したら `deno run -A harness/tools/build-codex-agents.ts` を実行し、`codex-agents/*.toml` も同じコミットに含める。push の前に `deno run -A harness/tools/build-codex-agents.ts --check` を通す (mantra の `lefthook.yml` の pre-push でも流れる)。

スキルと subagent の frontmatter は Claude Code の形式で書く。スキルは `name`・`description`・`allowed-tools` など、subagent は `name`・`description`・`tools`・`model` などを持つ。`description` は `>-` か引用符で書く。

## 命名と書式

スキル名は `dev-impl` のように小文字とハイフンで書き、ディレクトリ名と `name` をそろえる。TypeScript とシェルのインデントは空白 2 個、Python は 4 個です。

スキル内の参照は `<HARNESS_ROOT>/guidelines/core/testing.md` のように書きます。`<HARNESS_ROOT>` は `SKILL.md` のあるディレクトリから 2 階層上の絶対パスで、`harness/` のルートを指します。subagent への依頼は `HARNESS_ROOT=<絶対パス>` の行で始めてください。

スキルと subagent を名前で起動するときは、接頭辞の無い名前で書く。Claude Code と Codex では、プラグインの名前の付いた `harness:<スキル名>` に読み替えられる。Claude Code の subagent は `harness:<subagent 名>` に読み替える。Codex の subagent は、設定の `agents.<名前>` の名前で起動する。

## 文書の検査

文書の重複や長文は `doc_check.py`、日本語の表現は `yomiyasu_lint.py` で確認してください。コマンドは mantra のリポジトリの直下から実行します。

```sh
python3 harness/skills/workflow-doc-write/scripts/doc_check.py harness/AGENTS.md
python3 harness/skills/yomiyasu/scripts/yomiyasu_lint.py harness/AGENTS.md
```

## テスト

まず、変更前の実装で失敗するテストを書きます。`test_levels_cycle_exits_3` のように、対象・条件・期待結果を名前に含めてください。

Deno の `*_test.ts`、Python の `unittest`、シェルの `*_test.sh` は mantra のリポジトリの直下から実行します。カバレッジ率の下限はありません。

```sh
deno test --allow-read --allow-write --allow-run --allow-env harness/scripts/ harness/tools/
(cd harness/skills/utility-harness-measure/scripts && python3 -B -m unittest measure_test)
(cd harness/skills/workflow-doc-write/scripts && python3 -B -m unittest doc_check_test)
(for t in harness/skills/*/scripts/tests/*_test.sh; do sh "$t" || exit 1; done)
```

## 規則を直すとき

同じ種類の問題が繰り返したら、事例ごとの細則も検出の種類も足しません。問題の根にある原理を 1 つ決め、その原理を AI が新しい場面に自分で当てて判断できる形に、既存の規則を書き直します。事例ごとに細則を足すと、次の事例はまた規則の外で起き、規則だけが増えていくためです。

- 案を出す前に、これまでの事例に共通する原理を 1 文で書きます。案には、事例ごとの細則ではなく、その原理と置き場所を書きます
- 同じ種類の細則や事例の列挙が規則に既にあれば、原理に吸収して消します
- 例を添えるときは、原理をどう当てるかが分かるものだけにします
- 複数のスキルや生成物にまたがる置き換えでは、定義 (subagent の入出力)・呼び出し (スキル)・検収 (レビューの `checked`)・雛形を横断して整合を確かめます。1 か所だけを直して終えません
- 方針を 1 つの経路に入れるときは、同じ subagent を使う別の経路にも適用するかを決め、適用しないものは理由を残します

## コミットとプルリクエスト

動作が変わるかどうかでコミットを分けます。

```text
📝 docs: [STRUCTURAL] 実行例を追加する
🐛 fix: [BEHAVIORAL] 依存関係の循環を検出する
```

PR 本文には `Summary`、`Changes`、`Test Plan` を書きます。Issue を閉じる場合は冒頭に `Closes #N` を置いてください。設計段階では `Design-for: #N` を使います。
