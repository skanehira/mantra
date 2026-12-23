# harness の設計

- 種別: 設計方針書
- 読み手: ハーネスを直す人と、ハーネスを読み込む側 (端末の各ランタイム・sukuna) を直す人。開発者と sukuna の AI が、何をどこに置き、どう生成して各ランタイムに配るかを知るために読む

## 目的

開発の流れに使うスキル・subagent・規約を、このリポジトリに集める。原本は 1 つだけ持ち、Claude Code・Codex・OpenCode・DeepSeek Harness (以下 dsh) の形式に生成して配る。sukuna はこのリポジトリを 1 つのプロジェクトとして登録し、版を選んで読み込む。sukuna の AI は、実行の結果をもとにハーネスを直す PR を出す。

決定: ハーネスは dotfiles から外し、専用のリポジトリ `skanehira/harness` に置いて公開する
理由: dotfiles のハーネスは symlink で即座に反映されるので、実行ごとに版を固定できず、変更の前後を比べられない。プラグインにすれば、sukuna は版を指定して読み込める。dotfiles には個人の設定も混ざっていて、ほかの利用者に配れない
採らなかった案: sukuna のリポジトリに入れる (sukuna が特定のハーネスに結び付き、ハーネスとアプリの変更・CI・リリースが混ざる)

決定: ハーネスに関わる処理 (生成・各ランタイムへの登録・説明) は、すべてこのリポジトリに置く。dotfiles には、Claude Code の設定ファイルでプラグインを有効にする行だけを残す
理由: 処理が 2 つのリポジトリに分かれると、ハーネスの形を変えるたびに両方を直す必要がある。Claude Code はプラグインを有効にする行を設定ファイル `~/.claude/settings.json` に書き、このファイルは dotfiles の管理するファイルへの symlink である
採らなかった案: dotfiles の nix の activation から、このリポジトリの導入スクリプトを呼ぶ (dotfiles にハーネスの処理が残る)

## 名前

リポジトリ・プラグイン・marketplace の名前は、どれも `harness` にする。

| 使う場所 | 書き方 |
| --- | --- |
| Claude Code と Codex でのスキルの名前 | `harness:<スキル名>` (例: Claude Code で `/harness:dev-impl`) |
| OpenCode と dsh でのスキルの名前 | 接頭辞の無い `<スキル名>` (例: `dev-impl`) |
| `enabledPlugins` のキー | `harness@harness` |
| GitHub のリポジトリ | `skanehira/harness` |

## 置くもの

開発の流れが閉じる範囲、その入口になるアプリの雛形づくり、スキルを作ってレビューするためのスキルを置く。個人用の設定とスキルは dotfiles に残す。下の表のパスは、原本の置き場所 `src/` からの相対パスである (「ディレクトリ構成」)。

| 種類 | 置くもの |
| --- | --- |
| スキル (23 本) | 開発の流れの 17 本 (dev-spec、dev-feat-spec、dev-triage、dev-impl、dev-impl-quick、dev-bugfix、workflow-commit、workflow-create-pr、workflow-review、workflow-debate、workflow-design-notes、workflow-doc-write、utility-doc-audit、utility-library-research、yomiyasu、utility-harness-measure、utility-session-profile) と、アプリの雛形づくりと設計の 3 本 (fullstack-app-builder、demo-site-builder、llm-feature-design)、ハーネスの動作確認用の utility-harness-smoke、スキルを作るための 2 本 (utility-create-skill、utility-reviewing-skills) |
| subagent (5 本) | dev-impl-implementer、review-impl、review-bugfix、tech-investigation、動作確認用の harness-smoke-agent |
| 規約 | `guidelines/core/` の tdd・implementation・verification・design・testing・commit・investigation・orchestration (スキルが使う部分) と `references/`、質問の形式 (`questions.md`)、`guidelines/backend/` の go・rust、`guidelines/frontend/react/` |
| 配るスクリプト | `scripts/` の `check-ac-coverage.ts` とそのテスト |
| OpenCode の読み込み用のプラグイン | `opencode/plugin.ts` |
| 生成と導入の道具 | リポジトリの根の `tools/` の `build.ts`・`install.ts` と各テスト。配らない |
| 文書 | リポジトリの根の `README.md` (規模ごとの入口の案内)、`LICENSE`、`LICENSE-yomiyasu` |

dotfiles に残すもの: 個人用のスキル 31 本、fix-lsp-warnings、`guidelines/infra/`、hooks、`knowledge-profile.md`、statusline、各ランタイムの設定、グローバルの指示。

### 常に読み込んでいた規約の振り分け

グローバルの指示が常に読み込んでいた 3 本は、中身ごとに置き場所を分ける。

| 元のファイル | このリポジトリ | dotfiles |
| --- | --- | --- |
| documentation.md | 全体を `skills/workflow-doc-write/references/documentation.md` に置く | 「文書を書く前に workflow-doc-write を使う」の 1 行だけ |
| orchestration.md | スキルが使う部分 (モデルの割り当てと委譲の判断) を `guidelines/core/orchestration.md` に置く | ファイルを個人の設定として残す |
| collaboration.md | 質問の形式を `guidelines/core/questions.md` に置く。完了報告の 4 点は dev-impl-quick の本文に書く | 委任の受け方・報告の粒度・企画提案の姿勢を残す |

決定: グローバルの指示から「実装の前に tdd などを読む」と「調査の前に investigation を読む」を消す
理由: 実装は dev-spec・dev-impl・dev-impl-quick で行い、それぞれが規約を自分で読む。investigation は、調査報告の型 (`guidelines/core/references/doc-formats/investigation-report.md`) と同じ場所に置く。プラグインの置き場所は版ごとに変わるので、グローバルの指示から絶対パスで読めない

決定: fullstack-app-builder・demo-site-builder・llm-feature-design も、このリポジトリに置く
理由: demo-site-builder と llm-feature-design は、このリポジトリの規約 (tdd・design・testing・implementation) を読む。fullstack-app-builder は、dev-spec・dev-impl・workflow-commit へ引き渡す。demo-site-builder の付属スクリプトも実行する。dotfiles に残すと、dotfiles のスキルが clone の置き場所を絶対パスで読むことになる
採らなかった案: llm-feature-design だけを移す (dotfiles に残る 2 本が、clone の生成物を絶対パスで読み続ける)

決定: utility-create-skill と utility-reviewing-skills を、このリポジトリに置く
理由: utility-create-skill は作成したスキルを utility-reviewing-skills でレビューし、そのチェックリストはベストプラクティスの更新に合わせて直す。作成の手順とレビューの基準を同じプラグインで管理できる。作成には Claude Code の skill-creator プラグインが要る
採らなかった案: utility-create-skill だけを移す (チェックリストが dotfiles に残り、ベストプラクティスの更新を 2 つのリポジトリにまたがって行うことになる)

demo-site-builder の付属スクリプト `assets/cf-issue-deploy-token.sh` は、Cloudflare のトークンを読む 1Password の項目の名前 (`Personal/Cloudflare Token`) を既定値に持つ。項目の名前は秘密の値ではなく、環境変数 `CF_TOKEN_1P_REF`・`CF_ACCOUNT_1P_REF` で上書きできるので、そのまま公開する。

## ディレクトリ構成

手で書く原本はすべて `src/` に置き、生成物はリポジトリの根にランタイムごとのディレクトリ (`claude/`・`codex/`・`opencode/`・`dsh/`) として置く。

```text
harness/
├── src/                   # 原本。手で直すのはここだけ
│   ├── skills/<スキル名>/SKILL.md   # rulesync の形式
│   ├── subagents/<subagent 名>.md   # rulesync の形式
│   ├── guidelines/        # 各ランタイムのディレクトリへそのまま写す
│   ├── scripts/           # 配るスクリプト。同じく写す
│   └── opencode/plugin.ts # OpenCode の読み込み用のプラグイン。opencode/ へ写す
├── claude/                # 生成物。Claude Code のプラグイン
├── codex/                 # 生成物。Codex のプラグインと subagent の TOML
├── opencode/              # 生成物。OpenCode の読み込み用のプラグインと、それが登録するスキル・subagent
├── dsh/                   # 生成物。dsh のスキルとプリセットの設定
├── tools/                 # build.ts (生成)・install.ts (端末への導入)
├── .claude-plugin/
│   ├── plugin.json        # name: harness、version。版の正本
│   └── marketplace.json   # Claude Code 用。plugin の source は ./claude
├── .agents/plugins/
│   └── marketplace.json   # Codex 用。plugin の source は ./codex
├── docs/DESIGN.md
├── README.md
├── LICENSE
└── LICENSE-yomiyasu
```

決定: 生成物はランタイムごとのディレクトリにまとめ、リポジトリの根に直接置く
理由: 読む側は `skanehira/harness/claude/skills` のように、ランタイムの名前からたどれる。手で直す `src/` と生成物の境目が、ディレクトリの名前で分かる
採らなかった案: 生成物を `dist/<ランタイム>/` に置く (`dist/` の段は作り方を表すだけで、読む側のパスが 1 段深くなる)。生成物を 1 組だけ根に置き、全ランタイムで共有する (手で書く `guidelines/` と生成物の `skills/` が根に混ざる)。`plugins/<ランタイム>/` に置く (dsh の生成物はプラグインではない)

各ランタイムのディレクトリは、そのランタイムが読むものだけで完結する。中身は「ランタイムへの配り方」の表にある。

hooks はこのリポジトリに置かない。今のハーネスの hooks は個人用の 2 本だけだからである。

## 原本と生成

決定: 原本は rulesync の形式で 1 つだけ持ち、`tools/build.ts` が rulesync を呼んで各ランタイムのディレクトリを生成する。rulesync の版は `tools/build.ts` の中で固定する
理由: rulesync は、スキルと subagent を Claude Code・Codex・OpenCode・dsh の形式に変換する処理と、各ランタイムの形式の変化への追従を上流で持っている。このリポジトリで持つのは、rulesync が出さない部分だけで済む。版を固定するのは、rulesync の版が変わると生成物が変わり、CI の差分の検査が失敗するためである
採らなかった案: 変換をすべて自前の `build.ts` で書く (Codex・dsh・Claude Code・OpenCode の形式の変化に自分で追従する)。Lisp などの構造化した形式で原本を書き、構文木から生成する (原本のほとんどは散文で、構造が要るのは frontmatter の数項目だけである。散文の編集とレビューがしにくくなり、生成器もすべて自作になる)

原本の形は次のとおり。

- スキルは `src/skills/<スキル名>/SKILL.md`、subagent は `src/subagents/<subagent 名>.md` に置く。rulesync は `src/` を原本の置き場所として読む (`--input-roots src`)
- frontmatter には、どのランタイムにも出す `name`・`description`・`targets` と、ランタイム別の節を書く。例: `claudecode:` の節に `model: opus` と `tools` を書く。rulesync はランタイム別の節の値を、そのランタイムの出力にだけそのまま写す。ほかのランタイムの値へ読み替えない
- `description` は引用符か `>-` で書く。rulesync は厳密な YAML として読むので、`mode: implement` のような「語: 」を引用符なしで書くと読めない

本文は、どのランタイムにもそのまま渡す。本文にはランタイムに依る書き方をしない。例えば subagent の起動は「サブエージェント `review-impl` を起動する (モデル: opus を明示)」と書き、接頭辞 `harness:` やツール名を書かない。名前の読み替えは各ランタイムが行う (「ファイルの参照」の節の最後)。

`tools/build.ts` は次の順で生成する。

1. 原本の frontmatter をすべて厳密な YAML として読み、`name` と `description` があるかを確かめる。1 つでも読めないか欠けていれば、何も書かずに止まる
2. rulesync で、ランタイムごとにスキルと subagent を一時ディレクトリに生成する。対象は `claudecode-plugin`・`codexcli-plugin`・`codexcli` (subagent だけ)・`opencode`・`dsh` である。一時ディレクトリに出すのは、rulesync が Codex の subagent を出力先の `.codex/agents/` に書くためである。リポジトリの根に書くと、このリポジトリで Codex を使ったときに、プロジェクトの subagent としても登録される
3. rulesync が出さないものを足す
   - dsh のプリセットの設定 `dsh/presets.patch.yml`。次の行を 1 つのファイルに書く
     - プリセットの登録簿と、中身が空の既定のプリセット `host`。登録簿は既定のプリセットを必須とし、ACP の親はどのプリセットにも入らないためである
     - subagent ごとのプリセット。`name` をプリセットの `id` に、本文を persona の前置き (`prefix`) に入れる。本文の `{{` は `{ {` に変える (dsh の設定の中で置き換えの記法と読まれないため)。`model` と `tools` は写さない。ACP の dsh では subagent が親と同じツールを持つので、使ってよい操作は定義の本文に書く
     - `tool-subagent` の `allowedAgentPresets` に、subagent の名前を並べた行
   - プラグインの定義。`claude/.claude-plugin/plugin.json` と `codex/.codex-plugin/plugin.json` を、根の `.claude-plugin/plugin.json` の `name`・`version`・`description` から作る。Codex の側には `"skills": "./skills/"` も書く。rulesync が Codex のプラグイン向けの出力の直下に書く `plugin.json` (Agent Plugins の形式で、`name` が出力先のディレクトリ名になる) は移さない
   - 各ランタイムのディレクトリへの写し。`src/guidelines/`・`src/scripts/` と、根の `LICENSE`・`LICENSE-yomiyasu` を写す。`codex/` と `dsh/` には、rulesync の Claude Code 向けの出力の `agents/<subagent 名>.md` も写す。スキルが `<HARNESS_ROOT>/agents/review-impl.md` で基準を読むためである。`claude/` と `opencode/` は rulesync が `agents/*.md` を出すので写さない (本文は同じ)。`opencode/` には `src/opencode/plugin.ts` も写す
4. 一時ディレクトリの出力を、各ランタイムのディレクトリの決まった置き場所へ移す (「ランタイムへの配り方」の表)。移す前に、各ランタイムのディレクトリを空にする。消した原本の生成物を残さないためである

決定: 生成物はコミットし、CI で作り直したときに差分が出ないことを確かめる。生成物は手で直さない
理由: 読み込む側 (端末の各ランタイム・sukuna) は、ビルドせずにこのリポジトリを clone するだけで使える。sukuna は版のコミットをそのまま読める
採らなかった案: 生成物をコミットせず、読み込む側が入れるときにビルドする (読み込む側のすべてに Deno と rulesync の実行が要る)

CI は GitHub Actions で、`tools/build.ts` を実行してから `git status --porcelain -- claude codex opencode dsh` が空であることを確かめる。未追跡の生成物も差分に数える。あわせて Deno・Python・シェルのテストを流す。

## ランタイムへの配り方

決定: ランタイムごとにディレクトリを作り、そのランタイムの読み方で登録する
理由: ランタイムごとに、subagent の形式と登録の仕組みが違う。Codex のプラグインは subagent を持てない。dsh は subagent をプリセットとして設定に書く必要がある。1 つの形式のまま足りない分を各ランタイムで補うと、補う処理を読み込む側 (dotfiles・sukuna) がそれぞれ持つことになる
採らなかった案: Claude Code の形式を 1 つだけ置き、足りない部分を各ランタイムで変換する (変換の処理が dotfiles に残り、dsh の subagent を渡せない)

| ランタイム | 生成物の置き場所 | スキル | subagent | 端末での登録 |
| --- | --- | --- | --- | --- |
| Claude Code | `claude/` | `skills/` | `agents/*.md` | marketplace `skanehira/harness` からプラグイン `harness` を入れる |
| Codex | `codex/` | `skills/`。プラグインとして入れる | `agents/*.toml`。設定 `agents.<名前>.config_file` で TOML を指す | marketplace に clone のパスを足し、プラグイン `harness` を入れる。subagent は `~/.codex/config.toml` に書く |
| OpenCode | `opencode/` | `skills/` | `agents/*.md` | `plugin.ts` を OpenCode のプラグインとして読ませる。`plugin.ts` が、自分の隣の `skills/` と `agents/` を実体のパスのまま登録する |
| dsh | `dsh/` | `skills/`。設定 `customSkillDirs` で指す | `presets.patch.yml` のプリセット | `acp` 以外の各プロファイルの層 `~/.dsh/profiles/<名前>/cordis.patch.yml` に、`customSkillDirs` とプリセットの行を書く |
| sukuna | 版ごとの各ランタイムのディレクトリ | 「sukuna での読み込み」の節 | 同じ | 端末とは別に、実行ごとに渡す |

決定: OpenCode のスキルは、`plugin.ts` で登録する。`~/.config/opencode/skills/` などにリンクを置いて登録しない
理由: OpenCode は、リンクで置いたスキルの置き場所を、実体ではなくリンクの側のパスでモデルに渡す。リンクの側から 2 つ上を `<HARNESS_ROOT>` にすると、`guidelines/` が無い場所を指す
採らなかった案: OpenCode の設定ファイルの `skills.paths` に `opencode/skills` を書く (設定ファイル `~/.config/opencode/opencode.json` は dotfiles の管理するファイルへの symlink なので、dotfiles にハーネスの行が残る)

決定: 端末の dsh には、`acp` 以外の各プロファイルの層 (`~/.dsh/profiles/<名前>/cordis.patch.yml`) に書く。`acp` のプロファイルには書かない
理由: `acp` は sukuna が使い、版ごとのハーネスを `--patch` で渡す。すべてのプロファイルに効く home の層 (`~/.dsh/cordis.patch.yml`) に書くと、sukuna が渡す行と重なる。dsh は同じ id のプリセットと登録簿を 2 つずつ組み込み、警告を出さないので、どちらの版のプリセットが効くか決まらない
採らなかった案: home の層に書く (上の理由)。ハーネス専用のプロファイルを作る (端末でふだん使うプロファイルからハーネスが見えない)

Codex の subagent は、Codex のプラグインに subagent の項目が無いため、設定で TOML を指して登録する。Codex は `.agents/plugins/marketplace.json` と `.claude-plugin/marketplace.json` が両方あるときは前者を使うので、Claude Code と Codex で別のディレクトリを指せる。

## 端末への導入

決定: 端末への登録は `tools/install.ts` が行う。開発者は、端末ごとに 1 回と、このリポジトリを `git pull` したあとに実行する
理由: 登録の処理をこのリポジトリに集めるためである (「目的」の 2 つ目の決定)。Codex は、プラグインを入れた時点の写しを `~/.codex/plugins/cache/` に置いて読むので、更新のたびにプラグインを入れ直す必要がある
採らなかった案: Codex の marketplace に GitHub の `skanehira/harness` を登録し、`codex plugin marketplace upgrade` で更新する (スキルは GitHub の版、subagent は clone の版になり、2 つの版がずれる)

`tools/install.ts` は、何度実行しても同じ結果になる。各ランタイムに次のことを行う。

| ランタイム | すること |
| --- | --- |
| Claude Code | marketplace `harness` が無ければ `claude plugin marketplace add skanehira/harness` を、あれば `claude plugin marketplace update harness` を実行する。プラグイン `harness@harness` が入っていれば `claude plugin update harness@harness` を、入っていなければ `claude plugin install harness@harness` を実行する。marketplace を更新しただけでは、入っているプラグインの版は変わらないためである。有効にする行は dotfiles の設定ファイルに書かれ、すでにあれば変わらない |
| Codex | `codex plugin marketplace add <clone のパス>` と `codex plugin add harness@harness` を実行する。`~/.codex/config.toml` の目印で囲んだ範囲に、subagent ごとの `[agents.<名前>]` (`description` と、clone の `codex/agents/<名前>.toml` を指す `config_file`) を書く。`~/.codex/agents/` に古い生成物 (先頭に `# generated by harness scripts/sync-subagents.ts` の行がある TOML) があれば消す。同じ名前の subagent が 2 つ登録されるのを防ぐためである |
| OpenCode | `~/.config/opencode/plugins/harness.ts` に、clone の `opencode/plugin.ts` を読み込む 1 行を書く。このファイルが symlink なら、リンク先を書き換えないよう書かずに知らせる |
| dsh | `~/.dsh/profiles/` の下の、`package.json` を持つ `acp` 以外の各プロファイルの層 `cordis.patch.yml` に、`skill-filesystem` の `customSkillDirs` (clone の `dsh/skills`) と、`dsh/presets.patch.yml` の行を書く。層が空の配列 `[]` だけなら、その行を消してから書く (書き足すと配列でなくなるため) |

ランタイムのコマンドが見つからないときは、そのランタイムを飛ばして知らせ、残りを続ける。

## ファイルの参照

決定: スキル・subagent・規約から同じハーネスのファイルを読むとき、スクリプトを実行するときは、`<HARNESS_ROOT>/<パス>` で書く。`<HARNESS_ROOT>` は、読み込まれているランタイムのディレクトリ (例: `claude/`) の絶対パスである
理由: 生成物の置き場所はランタイムと版ごとに変わる。1 つの書き方にそろえると、読む側がスキルでも subagent でも規約でも、同じように絶対パスに直せる。コード例に相対パスを書くと、プロジェクトの作業ディレクトリでそのまま実行されてしまう
採らなかった案: `${CLAUDE_PLUGIN_ROOT}` を使う (Claude Code の変数なので、ほかのランタイムでは展開されない)。参照する側のファイルからの相対パス (subagent は自分の定義ファイルの置き場所を受け取らないので、直せない)

`<HARNESS_ROOT>` の値は、読む側によって次のように決まる。

| 読む側 | `<HARNESS_ROOT>` の決め方 |
| --- | --- |
| スキル | 起動したときに渡される SKILL.md のディレクトリの 2 つ上。各 SKILL.md の冒頭にこの決め方を書く |
| subagent | 起動したスキルが、依頼の本文の先頭に `HARNESS_ROOT=<絶対パス>` の 1 行を入れる。各 subagent の定義の冒頭に、この行を読むことと、無ければ止まることを書く |
| 規約 | 規約を読んだスキルか subagent が持っている値を使う |

例: dev-impl が commit の規約を読むときは `<HARNESS_ROOT>/guidelines/core/commit.md` と書く。dev-impl-implementer の起動の依頼は `HARNESS_ROOT=<絶対パス>` の行から始める。

SKILL.md の 2 つ上のディレクトリに `guidelines/` などがあるように、各ランタイムのディレクトリは `skills/<スキル名>/SKILL.md` の形でスキルを置き、`skills/` と同じ階層に写しを置く (「原本と生成」の手順 3)。

スクリプトは、作業ディレクトリに頼らない。スキルから実行するときの作業ディレクトリは、ランタイムによってプロジェクトのディレクトリにもスキルのディレクトリにもなる。スクリプトが読み書きする場所は、引数で受け取る。

スキルと subagent を名前で起動するときは、`dev-impl` や `review-impl` のように接頭辞の無い名前で書く。各ランタイムは、この名前を次のように読み替えて起動する。

| ランタイム | 起動する名前 |
| --- | --- |
| Claude Code | `harness:review-impl` (プラグインの名前を付ける) |
| Codex | スキルは `harness:<スキル名>`、subagent は `review-impl` (設定の `agents.<名前>` の名前) |
| OpenCode | `review-impl` |
| dsh | `subagent` のツールの `agent_preset` に `review-impl` を指定する |

## 版

決定: 版は `.claude-plugin/plugin.json` の `version` で表し、開発者が定期的に上げる。確かめ済みの版を示す `stable` のようなタグは作らない
理由: 読む側は、それぞれ自分でこのリポジトリを更新し、`version` を見てどの版になったかを確かめる。確かめ済みの版を示すタグを保つ手間をかけない
採らなかった案: merge のたびに version を上げ、確かめ済みの版に `stable` のタグを付け替える

ハーネスの変更は、PR を出して merge するだけにする。

sukuna は、`plugin.json` の `version` が変わったコミットを版の一覧として使う。そのため `plugin.json` は `.claude-plugin/plugin.json` から動かさない。`claude/` と `codex/` のプラグインの定義は、生成のときにここから `version` を写す。

同じ端末でも、ランタイムごとに読む版がずれることがある。読む版は次のとおり決まる。

| ランタイム | スキル | subagent |
| --- | --- | --- |
| Claude Code | GitHub から取り込んだプラグインの版 | 同じ |
| Codex | `tools/install.ts` を最後に実行したときの clone の版 | clone の作業ツリーの版 |
| OpenCode | clone の作業ツリーの版 | 同じ |
| dsh | clone の作業ツリーの版 | 同じ |
| sukuna | 実行ごとに渡す版 | 同じ |

Codex のスキルと subagent の版は、`git pull` のあと `tools/install.ts` を実行するまでずれる。

## 改善を書き込む先

決定: ハーネスを直す PR は、利用者ごとのリポジトリに出す。開発者は `skanehira/harness` をそのまま sukuna に登録し、ほかの利用者は fork か手元の clone を登録する
理由: ほかの利用者は `skanehira/harness` に push できない。開発者もほかの利用者と同じく、sukuna にプロジェクトとして登録して使う
採らなかった案: 上流のスキルは書き換えず、利用者の追記ファイルにだけ改善を書く (改善が追記に限られ、規則を消す・まとめる改善ができない)

ほかの利用者は、上流の更新を自分のリポジトリの issue として取り込む。汎用の改善は、利用者が選んで上流へ PR を出せる。

ハーネスを直す PR は原本 (`src/`) を直し、`tools/build.ts` で作り直した生成物を同じ PR に含める。

## sukuna での読み込み

sukuna は、設定したこのリポジトリを起動時に clone し、選んだ版のランタイムのディレクトリをランタイムごとに渡す。

| ランタイム | 渡し方 |
| --- | --- |
| Claude Code | Agent SDK の `plugins` に `<版>/claude` を渡す |
| Codex | スキルは app-server の `skills/extraRoots/set` に、今の版の根の代わりに `<版>/codex` を渡す。subagent は設定の上書きで `agents.<名前>.config_file` に `<版>/codex/agents/<名前>.toml` を渡す |
| dsh | `acp` のプロファイルに、`--patch` で `customSkillDirs` に `<版>/dsh/skills` を渡し、`--patch <版>/dsh/presets.patch.yml` も渡す。`tools/install.ts` は `acp` に書かないので、端末用のハーネスと重ならない |

- ランタイムのディレクトリの無い古い版を選んだときは、版の根を渡す
- 端末用に入れたハーネスも、ユーザー設定から読み込まれる。同じスキルが 2 つ見えるのを防ぐため、sukuna は端末用のハーネスを実行ごとに止める。Claude Code では Agent SDK の `settings` で `enabledPlugins` の `harness@harness` を `false` にする。`plugins` で渡したプラグインと入れたプラグインの名前が同じときは、渡した方だけが読み込まれる。`enabledPlugins` の指定は、名前が違う版を入れていたときの備えである
- `settingSources` からユーザー設定は外さない。外すと、ユーザーの CLAUDE.md とほかの設定も読まれなくなる
- 版を戻すときは、選んだ版のコミットを読み取り専用の作業ツリーに展開して渡す。戻す画面と記録の仕方は sukuna の設計書に書く

## 依存

- deno: `tools/` と `scripts/` の TypeScript を動かす。dev-spec が `check-ac-coverage.ts` を使う。`tools/build.ts` は rulesync を `npm:rulesync@<版>` として Deno から動かすので、Node.js は要らない
- python3: workflow-doc-write の検査と yomiyasu のリンターが使う

## 用語・成果物一覧

| 用語・成果物 | 定義 | 作る者 | 使う者 |
| --- | --- | --- | --- |
| ハーネス | エージェントの振る舞いを決めるスキル・subagent・規約の一式 | 開発者、sukuna の AI | 4 つのランタイムと sukuna |
| 上流 | `skanehira/harness` | 開発者 | ほかの利用者 (fork の元) |
| 原本 | `src/` の一式 (`skills/`・`subagents/`・`guidelines/`・`scripts/`・`opencode/plugin.ts`) | 開発者、sukuna の AI | `tools/build.ts` |
| 生成物 | ランタイムのディレクトリ (`claude/`・`codex/`・`opencode/`・`dsh/`) の一式 | `tools/build.ts` | 端末の各ランタイム、sukuna |
| rulesync | スキルと subagent を各ランタイムの形式に変換する OSS (dyoshikawa/rulesync) | 上流 | `tools/build.ts` |
| `plugin.json` の `version` | ハーネスの版 | 開発者が定期的に上げる | 端末の利用者、sukuna の版の一覧、`claude/` と `codex/` のプラグインの定義 |
| Codex の subagent の TOML | `codex/agents/<名前>.toml` | `tools/build.ts` (rulesync) | Codex (設定の `config_file` から) |
| dsh のプリセット | `dsh/presets.patch.yml` の、subagent ごとの設定の行 | `tools/build.ts` | dsh |
| `src/opencode/plugin.ts` | OpenCode に、写した先の `opencode/` の `skills/` と `agents/` を実体のパスで登録するプラグイン | このリポジトリ (`tools/build.ts` が `opencode/` に写す) | OpenCode |
| `tools/install.ts` | 端末の各ランタイムに生成物を登録する導入スクリプト | このリポジトリ | 開発者、ほかの利用者 |
| `<HARNESS_ROOT>` | スキル・subagent・規約の中のパスの起点になる、読み込まれているランタイムのディレクトリの絶対パス。subagent には依頼の本文の `HARNESS_ROOT=` の行で渡す | スキル (自分の置き場所から求める) | スキル・subagent・規約を読むエージェント |
| `guidelines/core/questions.md` | 判断を求めるときの質問の形式 | collaboration.md から移す | dev-impl、dev-feat-spec、dev-triage、dev-bugfix、workflow-doc-write、utility-harness-measure、utility-library-research、utility-create-skill、utility-reviewing-skills、commit、design、implementation |

## 未解決の論点

なし。

## 依拠する外部事実

| 事実 | 確認元 | 確認日 |
| --- | --- | --- |
| Claude Code のプラグインは skills・agents・hooks・MCP などを持てるが、CLAUDE.md と permission は持てない | Claude Code の公式ドキュメント「plugins/manifest-reference」 | 2026-12-08 |
| Claude Code はローカルのディレクトリを marketplace にでき、git のリポジトリならコミットから版を決める (`version` があればそれを使う) | 同「plugins/install」「plugins/loading」 | 2026-12-09 |
| Agent SDK は `plugins: [{ type: "local", path }]` で実行ごとにプラグインを渡せる。`settings` の値は flag の層に入り、単一の値はユーザー設定より優先される | 同「agent-sdk/plugins」「agent-sdk/typescript」「agent-sdk/configuration」 | 2026-12-09 |
| Agent SDK の `settings` で `enabledPlugins` の 1 キーを `false` にすると、そのプラグインは読み込まれない。`plugins` で同じ名前のプラグインを渡すと、無効にしなくても渡した方だけが読み込まれる | Agent SDK 0.3.332 の `query()` の init のメッセージの `plugins` | 2026-12-09 |
| rulesync 50.0.0 は、確認した当時のスキル 15 本と subagent 3 本を、本文を変えずに Claude Code のプラグイン・Codex のプラグインと TOML・OpenCode・dsh の形式に生成する。スキルの付属ファイルと実行権も写す。dsh の subagent と、スキルの外のファイル (`guidelines/` など) は出さない | リポジトリの写しを `rulesync import` で取り込み、`rulesync generate` の出力を元と diff で比べた | 2026-12-16 |
| rulesync はランタイム別の節の値をそのランタイムの出力にだけ写し、ほかのランタイムの値へ読み替えない。本文を置き換える機能は無い | rulesync 50.0.0 の `src/features/subagents/codexcli-subagent.ts` と docs・src の検索 | 2026-12-16 |
| rulesync は `--input-roots src` で `src/skills/` と `src/subagents/` を原本として読み、`npm:rulesync@50.0.0` として Deno から動く。プラグイン向けの出力先は、あらかじめ作っておく必要がある | 写しで `deno run -A npm:rulesync@50.0.0 generate --input-roots src --targets claudecode-plugin --output-roots ./claude` を実行 | 2026-12-16 |
| rulesync は frontmatter を厳密な YAML として読み、`description` に引用符なしの「語: 」があるファイルの取り込みに失敗する。確認した当時の原本 (全 18 ファイル) では `agents/dev-impl-implementer.md`・`skills/dev-impl-quick/SKILL.md`・`skills/utility-doc-audit/SKILL.md` が当たった | js-yaml で全 18 ファイルを読んだ | 2026-12-16 |
| Claude Code は `claude plugin marketplace update` だけでは入っているプラグインの版を変えず、`claude plugin update <プラグイン>` で marketplace の新しい `version` に入れ替える | `CLAUDE_CONFIG_DIR` を一時ディレクトリに向け、ローカルの git リポジトリの marketplace で `version` を上げて実行した (Claude Code 2.1.347。GitHub の marketplace と起動時の自動更新は試していない) | 2026-12-17 |
| Codex 0.178.0 のプラグインの定義の項目は `name`・`version`・`description`・`keywords`・`skills`・`mcpServers`・`hooks`・`interface`・`extensions` で、subagent の項目は無い | Codex の実行ファイルの文字列 (`RawPluginManifest`) | 2026-12-16 |
| Codex は `.agents/plugins/marketplace.json` と `.claude-plugin/marketplace.json` が両方あるとき、前者の plugin の source を使う | 一時的な `CODEX_HOME` に、2 つが別のディレクトリを指す marketplace を `codex plugin marketplace add` で足して入れた | 2026-12-16 |
| Codex は設定 `agents.<名前>.config_file` で指した TOML を subagent として登録し、起動できる。`-c` による設定の上書きでも登録できる | `codex debug prompt-input` で `spawn_agent` の `agent_type` に出ることを確かめ、`codex exec -c 'agents.<名前>.config_file=…'` で起動した subagent が TOML の中にしかない文字列を返した | 2026-12-16 |
| Codex はプラグインを `~/.codex/plugins/cache/<marketplace>/<プラグイン>/<version>/` にディレクトリごと写して読む。ローカルのパスの marketplace は `codex plugin add` を実行し直すと写し直す。Git の marketplace は `codex plugin marketplace upgrade` で取り込み直し、写しも更新する。起動しただけでは取り込み直さない | 一時的な `CODEX_HOME` で実行 (起動は未ログインの `codex exec`・`codex debug prompt-input`・`codex app-server`)。ローカルのパスの marketplace は、同じ `version` のまま原本を書き換えて `codex plugin add` を実行し直し、写しに反映されることを確かめた | 2026-12-16 |
| Codex の写した先でも、`<HARNESS_ROOT>` で規約を読み、スクリプトを実行できる | PoC のプラグインを `codex exec` で起動 | 2026-12-09 |
| OpenCode のプラグインは `ctx.skill.transform` と `ctx.agent.transform` で skills と agents を足せる。プラグインで登録したスキルと subagent は、`<HARNESS_ROOT>` で規約を読み、スクリプトを実行できた | anomalyco/opencode のドキュメント「build/plugins/server」と、PoC のプラグインを `opencode run` で起動 | 2026-12-09 |
| OpenCode 2.0.22 は、リンクで置いたスキルの置き場所を、リンクの側のパスでモデルに渡す | プロジェクトの `.opencode/skills/` にリンクで置いたスキルを `opencode run` で起動し、`<HARNESS_ROOT>` の読み込みがリンクの側で失敗した | 2026-12-16 |
| dsh は、`customSkillDirs` などの置き場所の直下の `<名前>/SKILL.md` を読み、スキルを読み込むときに置き場所をモデルに渡す | dsh の `packages/skill/skill-filesystem/README.md` と、PoC のスキルの起動 | 2026-12-09 |
| dsh の ACP のプロファイルに `--patch` で登録簿とプリセット 3 つを足すと、親は「サブエージェント review-impl を起動して」だけで `agent_preset` に正しい名前を付けて起動する。子は本文を前置きとして持つ | DGX Spark の DeepSeek-V4.1-Flash-1017 で `dsh --profile acp` を ACP で動かした | 2026-12-16 |
| dsh のプリセットに書いたツールの設定は ACP では効かず、子は親と同じツールを持つ | 同上 | 2026-12-16 |
| dsh の home の層にプリセットと登録簿の行を書き、同じ行を `--patch` でも渡すと、組み上がった設定に同じ id の行が 2 つずつ入る。起動は成功し、警告は出ない | PoC の `DSH_HOME` で `dsh --profile acp --dump-config` を実行し、`preset-review-impl` と `agent-preset-registry` の行を数えた | 2026-12-17 |
| dsh のプロファイルの層 (`profiles/<名前>/cordis.patch.yml`) に `tools/install.ts` が書いた行で、ACP の親がプリセット `review-impl` を起動し、`skill` のツールでハーネスのスキルを読み込む。層が空の配列 `[]` のまま書き足すと、dsh は起動に失敗する | DGX Spark の DeepSeek-V4.1-Flash-1017 で ACP を動かした | 2026-12-17 |
| subagent は自分の定義ファイルの置き場所を受け取らない (Claude Code)。スキルから `HARNESS_ROOT` を渡せば、Claude Code・Codex・OpenCode の subagent が規約を読み、スクリプトを実行できる | PoC のスキルを `claude -p`・`codex exec`・`opencode run` で起動 | 2026-12-09 |
| スキルから実行したスクリプトの作業ディレクトリは、Claude Code・Codex・dsh ではプロジェクトのディレクトリ、OpenCode ではスキルのディレクトリだった | 同上 | 2026-12-09 |
| Codex の app-server の `skills/extraRoots/set` に `<版>/codex` (`.codex-plugin/plugin.json` だけを持つディレクトリ) を渡したとき、スキルを読むか | sukuna の `docs/design/FEASIBILITY.md` は、`.claude-plugin` を持つディレクトリを渡したときに `<プラグイン名>:<スキル名>` で並ぶことだけを記録している | 未確認 |
| `version` を上げないまま merge したコミットを、端末のプラグインの更新が取り込むか | Claude Code の公式ドキュメント「plugins/loading」は、`version` があればそれを版にすると書く。取り込みの挙動は書かれていない | 未確認 |
