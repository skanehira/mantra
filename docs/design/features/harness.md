# ハーネスの置き場所と受け渡し

- 種別: 機能設計書
- 対象 UC: UC-014 (docs/design/USECASES.md)

## 何を作るか

ハーネスを mantra のリポジトリに原本だけで置き、会話の実行を開くときに、そのパスをプラグインとして AI に渡す機能である。ハーネスとは、開発の流れに使うスキル・サブエージェント・規約の一式を指す。端末の CLI では使わず、mantra の会話の AI だけが使う。

**使う人**: 開発者

**流れ**:

1. 開発者か、ハーネスを直す改善案が、mantra のリポジトリにあるハーネスの原本を直す。
2. 開発者が原本を直したときは main にコミットする。ハーネスを直す改善案を反映すると、アプリが main に直でコミットする。
3. 会話を始めるときや実行を開くたびに、アプリはその時点の作業ツリーのハーネスをプラグインとして渡す。スキルの名前の付け方は、追加の指示で伝える。
4. 新しい会話は、いつもその時点の新しいハーネスで動く。

**主な決まり**:

- ハーネスは Claude Code がそのままプラグインとして読める形の原本だけで置く。ランタイムごとの生成物は持たない
- アプリはハーネスの取得・版の管理・番ごとの記録をしない。会話を開くたびに、作業ツリーのハーネスをプラグインとして AI に渡す (BR-123)
- ハーネスを直す改善案は原本だけを直し、main に直でコミットする
- 実装スキルの候補、教訓を拾う AI に渡す目次、スキルの名前の付け方の判定は、原本から読む
- Codex には、スキルは同じ原本を渡し、サブエージェントの定義は原本から作った TOML を渡す
- 端末の CLI にはハーネスのプラグインを入れない。CLI で入れたハーネスは使わない

## 部品と設計手法

| 部品 | 選んだ手法 | 選ばなかった手法と理由 |
| --- | --- | --- |
| 実行に渡すもの (プラグイン、ハーネスの追加の指示) | デシジョンテーブル | 状態機械: 渡すものは、ハーネスのディレクトリがあるかと呼び出しの種類で決まり、移り変わる状態を持たない |
| Codex 用のサブエージェントの定義 (原本から TOML を作る) | 契約 | 不変条件: 変換は原本の md と TOML の対応で決まり、守り続ける状態を持たない |
| ハーネスの原本の読み出し (実装スキルの候補・スキルの名前の判定・教訓の目次) | 契約 | 不変条件: 読み出すたびにファイルを読むだけで、守り続ける約束を持たない |
| 前の版のデータの片付け | シーケンス | 状態機械: 起動のたびに同じ順で、残っているものだけを消す |

## 入出力と振る舞い

### この機能の前提

- アプリのリポジトリの場所は `features/improvements.md`「対象のリポジトリの手元の clone」の「アプリ・ハーネス」の行に従う。その下の `harness/` を「ハーネスのディレクトリ」と呼ぶ
- ハーネスの中の決まりは `harness/docs/DESIGN.md` が正本である。例は、`<HARNESS_ROOT>` の決め方、スキルと subagent の名前の読み替えである。本書は、mantra のリポジトリに置くことで決まる点と、mantra のアプリとの関係だけを持つ
- プラグインの名前は `harness` に固定する。Claude Code と Codex でのスキルの名前は `harness:<スキル名>` になる
- 端末の CLI ではハーネスを使わない。端末の Claude Code と Codex にはハーネスのプラグインを入れない
- ハーネスは mantra 専用である。Claude Code のプラグインの形の原本だけを持ち、Codex・OpenCode・dsh 向けの生成物は持たない

### 置き場所

ハーネスの原本は、mantra のリポジトリの `harness/` に置く。Claude Code がそのままプラグインとして読める形である。

```text
mantra/
└── harness/
    ├── .claude-plugin/plugin.json  # プラグインの定義。name: harness
    ├── skills/<スキル名>/SKILL.md
    ├── agents/<subagent 名>.md
    ├── codex-agents/<subagent 名>.toml  # 生成物。agents/*.md から作る
    ├── guidelines/
    ├── scripts/
    ├── tools/build-codex-agents.ts  # codex-agents を作る
    ├── docs/DESIGN.md        # ハーネスの中の決まり
    ├── AGENTS.md             # ハーネスを直す人とエージェントへの案内
    ├── README.md
    ├── LICENSE
    └── LICENSE-yomiyasu
```

- スキルとサブエージェントの frontmatter は Claude Code の形式で書く。skill は `name`・`description`・`allowed-tools` などを、サブエージェントの定義は `name`・`description`・`tools`・`model` などを持つ
- 手で直すのは原本 (`harness/skills/`・`harness/agents/*.md`・`harness/guidelines/`・`harness/scripts/` など) だけである。`harness/codex-agents/` の TOML は `harness/tools/build-codex-agents.ts` が `harness/agents/*.md` から作る生成物である。rulesync・ランタイムごとのディレクトリ (`claude/`・`codex/` など) は持たない
- `deno run -A harness/tools/build-codex-agents.ts` で `harness/codex-agents/` を作る。`--check` を付けると、作った結果とコミットしたファイルが一致するかを確かめ、違えば終了コード 1 で終わる
- 原本を直したら生成を実行し、生成物も同じコミットに入れる。push の前に `--check` を通す (`lefthook.yml` の pre-push でも流す)
- `harness/` の下の `.ts` は Deno で動かす。mantra の `vp check` と TypeScript の検査の対象から外す (DESIGN.md「開発・検証コマンド」)

決定: ハーネスを mantra のリポジトリに置き、ハーネスの固有の知識をアプリの一部にする (開発者の判断)
理由: ハーネスを任意のリポジトリとして登録できる作りでは、アプリがハーネスの構成を知らない。そのため、取得・版の展開・受け渡し・直す先の clone といった仕組みが増え、生成物の写しを改善案が書き換える不具合も起きた。同じリポジトリに置けば、原本の場所をアプリが前提にでき、改善案の編集先も `harness/` に限れる
採らなかった案: ハーネスを別のリポジトリのまま、直す先の設定に生成のコマンドを足す (汎用の仕組みがさらに増える)

決定: Claude Code のプラグインの形の原本だけを持ち、Codex 用のサブエージェントの TOML だけを原本から作ってコミットする (開発者の判断)
理由: ハーネスは mantra 専用で、ほかの端末の CLI には配らない。スキルは Codex も同じ形式をそのまま読める。サブエージェントの定義だけは Codex が TOML を要るので、dotfiles で nix が設定の TOML を生成していたのと同じく、1 つの原本から作る。生成物もコミットすれば、会話を開くたびに作る処理が要らない
採らなかった案: これまでのように原本から各ランタイムの生成物を作る (スキルや規約の写しまで持つことになる)。Codex 用の TOML を手で書く (サブエージェントの本文を 2 か所に持つ)

決定: skanehira/harness は、git subtree で履歴ごと `harness/` に取り込む。取り込みの PR は、squash ではなく merge のコミットで入れる (開発者の判断)
理由: mantra の git の履歴で、ハーネスのファイルをいつ誰がどう直したかを辿れる。squash で入れると、取り込んだ履歴が 1 つのコミットにまとまり、履歴ごと取り込む意味が無くなる
採らなかった案: 履歴を含めずに写す (取り込む前の履歴は、元のリポジトリでしか辿れない)

### 実行に渡すもの

ランナーは実行を開くたびに、アプリのリポジトリの作業ツリーにある `harness/` をハーネスとして選ぶ。Claude Code でも Codex でも同じ `harness/` を使う。

次の表では、選んだ場所を `<ハーネスのディレクトリ>` と書く。`options` の列は Claude Code に渡す値である。Codex には `features/agent.md`「ハーネスの渡し方」に従って同じハーネスを渡す。実行を開くたびに選び直す。

| 呼び出しの種類 | `options.plugins` | ハーネスの追加の指示 |
| --- | --- | --- |
| 会話の実行 (開発者が始めた会話とスレッド) | `[{ type: "local", path: <ハーネスのディレクトリ> }]` | 「ハーネスの追加の指示」の文 |
| 一覧だけを取る呼び出し (`features/runtime.md`「候補の一覧の取り方」) | 会話の実行と同じ | (使わない) |
| 1 回きりの呼び出し (題名や定期レポートなど) | 渡さない | (使わない) |

- `options.settings` にハーネスのために足すものは無い。タイムラインを止める `enabledPlugins` は `features/runtime.md`「Claude Code の実行でタイムラインを渡す」に従う。会話の実行と一覧だけを取る呼び出しでは、`settingSources` は渡さないままにし、ユーザーの設定を読ませる。1 回きりの呼び出しでは `features/runtime.md`「Agent SDK を包む Port」に従う
- 端末にハーネスのプラグインを入れないので、`enabledPlugins` でハーネスを止める設定は渡さない
- `<ハーネスのディレクトリ>` が無いときは、プラグインを渡さず、追加の指示も渡さない
- 実行を開くたびに選ぶので、新しい会話を始めるときは、その時点の作業ツリーのハーネスが渡る。作業ツリーに未コミットの変更があれば、それも含めて渡る。動いている会話も同じパスを読むので、会話の途中でハーネスが変わると、後に読み込むファイルは新しい中身になることがある。版を記録しないので、どの版で動いたかは分からない
- Codex では、同じ `harness/` をスキルの置き場所として渡し、サブエージェントの定義は `harness/codex-agents/*.toml` を渡す (`features/agent.md`「ハーネスの渡し方」)

決定: アプリが、会話の実行を開くたびに、作業ツリーのハーネスのパスを渡す (開発者の判断)
理由: CLI でハーネスのプラグインを入れずに済む。ハーネスが mantra のリポジトリの作業ツリーにあるので、取得も版の管理も要らない。新しい会話はいつも作業ツリーの最新のハーネスで始まる
採らなかった案: CLI でプラグインを入れて端末と同じハーネスを使う (ハーネスを直すたびに端末ごとに導入し直す)。取得した版を状態のディレクトリに置いて渡す (版の管理が要る)

### ハーネスの追加の指示

ランナーは、会話の実行を開くたびに、次の文を追加の指示として渡す (`features/conversation.md`「AI の実行の設定」)。

```text
このセッションには、ハーネスのプラグイン harness を読み込んでいます。
- 指示や手順が、スキルやサブエージェントを接頭辞の無い名前 (dev-triage、dev-impl、review-impl など) で指していても、harness: の付いた同じ名前のもの (harness:dev-triage など) を使ってください。
- harness: の付いたものが無いときだけ、接頭辞の無い名前のものを使ってください。
```

- 接頭辞のない名前でスキルが指定されたときに、渡したハーネスのスキルを使うかを決める指示である。実装スキルの指定がないときに、例に挙げたスキルを呼ぶ指示ではない (`features/design-implementation.md`「スキルを選ぶ人」)

決定: スキルの名前の付け方は、実行を開くたびに渡す追加の指示で伝える
理由: スキルの名前は、プラグインの名前が付けられた `harness:<スキル名>` になる。指示や手順は接頭辞の無い名前で書かれているので、渡したハーネスのスキルを使うよう実行ごとに伝える
採らなかった案: 追加の指示を渡さず、接頭辞の無い名前に任せる (端末のスキルや別のスキルと取り違える)

### Codex 用のサブエージェントの定義

Codex は、サブエージェントの定義に TOML の設定ファイルを読む。md のファイルは読めない。ハーネスのリポジトリには md の定義を原本として置き、Codex 用の TOML はスクリプトで原本から作って、同じリポジトリにコミットする。

- 生成物は `harness/codex-agents/<subagent 名>.toml` に置く。`harness/tools/build-codex-agents.ts` が `harness/agents/*.md` から作る
- TOML は、`name` (frontmatter の `name`)、`description` (frontmatter の `description`)、`developer_instructions` (本文) を持つ
- TOML のパスを `agents.<名前>.config_file` に渡す (`features/agent.md`「ハーネスの渡し方」)
- 開発者が原本を直したときの生成と、push の前の確認は「置き場所」に従う
- ハーネスの改善案を反映するときは、アプリが手順 5 で生成を実行し、生成物を同じコミットに入れる (`features/improvements.md`「反映の手順」)。生成物は変更の単位にしない
- 原本の md が読めないか、`name` か `description` が無いときは、生成のスクリプトは理由を出して終了コード 1 で終わる

決定: Codex 用の TOML は原本から作るスクリプトで生成し、コミットする (開発者の判断)
理由: Codex のサブエージェントの定義は TOML でしか渡せない。dotfiles で nix が設定の TOML を生成していたのと同じく、1 つの原本から TOML を作れば、本文を 2 か所に持たずに済む。生成物もコミットすれば、会話を開くたびに作る処理が要らない。push の前の `--check` で、原本を直して生成し忘れたまま push するのを防ぐ
採らなかった案: 実行を開くたびに状態のディレクトリに作る (実行のたびに作る処理と状態のディレクトリの管理が要る)。Codex 用の TOML を手で書く (サブエージェントの本文を 2 か所に持つ)

### ハーネスの原本の読み出し

アプリは、次の 3 つの用途で、アプリのリポジトリの作業ツリーにある `harness/` を読む。読むたびにファイルを読み、覚えておかない。

| 用途 | 読むもの | 結果 |
| --- | --- | --- |
| 実装スキルの候補 (`features/design-implementation.md`「実装スキルの候補」) | `harness/skills/<スキル名>/SKILL.md` があるディレクトリの名前 | 出どころ「ハーネス」の候補 |
| 実装スキルの名前の付け方 (`features/design-implementation.md`「スキルを選ぶ人」) | 接頭辞の無いスキル名について、`harness/skills/<スキル名>/SKILL.md` があるか | あれば、新しい会話の最初のコマンドを `/harness:<スキル名>` にする |
| 教訓を拾う AI に渡す目次 (`features/lessons.md`「拾う AI」) | `harness/skills/*/SKILL.md` と `harness/agents/*.md` の frontmatter の `name`・`description`、`harness/guidelines/` の下の `.md` のパス | スキル・サブエージェント・規約の一覧。規約のパスは `guidelines/` から始まる形で書く |

- アプリのリポジトリの場所は、ランナーと画面のサーバーのどちらも、起動に使うファイルの 2 つ上のディレクトリとする。環境変数 `MANTRA_APP_REPOSITORY` があれば、両方のプロセスがその値を使う (`features/operations.md`「環境変数」)
- `harness/skills/` が無いか読めないときは、3 つとも「ハーネスが無い」として扱う。実装スキルの候補にハーネスの行を出さず、名前に接頭辞を付けず、目次には「ハーネスは見つからない」と書く
- frontmatter が読めないファイルは、目次から外す。外したことはランナーのログに出す

決定: 原本を、アプリのリポジトリの作業ツリーから読む
理由: 会話に渡すハーネスと同じリポジトリの作業ツリーにあり、別の置き場所を探さなくてよい。原本はスキルの名前と説明を持ち、サブエージェントの本来の定義もそこにある
採らなかった案: 生成物の TOML からサブエージェントの定義を読む (原本と写しのどちらを読むかを決めることになる)

### 前の版のデータの片付け

この機能に合わせたデータの移行は、`vp run prod` を起動し直す更新で入れる (`features/operations.md`「更新」)。

**マイグレーション**:

1. `settings` のキー `harness_repository` と `harness_state` の行を消す
2. `improvements` の `target` が `harness` で、状態が `open` か `applying` の行を消す。変更の単位・コメント・教訓との対応は、外部キーの連鎖で消える。結びついていた教訓は、改善案の対象に戻る (`features/lessons.md`「教訓の状態と、改善案の対象」)
3. `lesson_candidates` の列 `harness` を消す

**ランナーの起動の後始末**:

1. 状態のディレクトリの `harness/repo.git` と `harness/versions/` があれば消す
2. 状態のディレクトリの `improvements/repos/harness/` があれば消す

- 会話の記録の `turn_end` の `payload` に残る `harness` は消さない。読む側は、この項目を読まない
- 改善の回は、切り替えの間は止めておく (下の「切り替えの手順」)。そのため、マイグレーションの 2 で消す行は、ふつうは無い

**切り替えの手順** (開発者が 1 回だけ行う):

1. 改善の設定で、改善を止める
2. レビュー待ちのハーネスの改善案を、今の仕組みで反映するか却下し終える (開発者の判断)
3. dotfiles のリポジトリに PR を出し、`agents/bindings/claude/settings.json` から `enabledPlugins` の `harness@harness` と `extraKnownMarketplaces` の `harness` を消す
4. 端末から、CLI で入れたハーネスの登録を外す。Codex の `~/.codex/config.toml` から `[marketplaces.harness]`・`[plugins."harness@harness"]`・`[agents.<名前>]` の行を消し、OpenCode の `~/.config/opencode/plugins/harness.ts` と dsh のプロファイルの行を消す
5. skanehira/harness を `harness/` に subtree で取り込み、原本だけの形にする PR を、merge のコミットで入れる。`claude/` の中身を `harness/` の直下に移し、`src/`・`codex/`・`opencode/`・`dsh/`・`tools/`・`.agents/`・`.github/`・marketplace の定義を消す。代わりに `harness/tools/build-codex-agents.ts` を置き、生成した `harness/codex-agents/` をコミットする
6. mantra を更新する (マイグレーションと後始末が入る)。会話の実行が、作業ツリーのハーネスを渡すようになる
7. 改善を再開する

- skanehira/harness は、アーカイブせずに残す (開発者の判断)

決定: 切り替えの時点でレビュー待ちのハーネスの改善案が残っていれば、消して教訓を改善案の対象に戻す
理由: 残った改善案のブランチは skanehira/harness の clone にあり、mantra のリポジトリには反映できない。教訓を対象に戻せば、次の回で原本を直す案として作り直される
採らなかった案: 残った改善案を mantra のリポジトリへ写す (多くの案が生成物の写しを書き換えており、そのままでは使えない)

## 実装の配置

| 処理 | 層 | 実装先ファイル | 作る / 足す |
| --- | --- | --- | --- |
| ハーネスの原本 (skanehira/harness を subtree で取り込む) | ハーネス | `harness/.claude-plugin/plugin.json`、`harness/tools/build-codex-agents.ts`、`harness/docs/DESIGN.md`、`harness/AGENTS.md`、`harness/README.md` | 作る |
| ハーネスの中の決まりを、mantra のリポジトリに原本だけを置く形に合わせる (置き場所・原本と Codex 用の生成物・`<HARNESS_ROOT>`・名前の読み替えの節と、`.claude-plugin/plugin.json` の `repository`) | ハーネス | `harness/docs/DESIGN.md`、`harness/AGENTS.md`、`harness/README.md` | 足す |
| push の前に、Codex 用のサブエージェントの生成物が原本と一致するかを確かめる | 設定 | `./lefthook.yml` | 足す |
| ハーネスを直すときは `harness/AGENTS.md` に従う旨の案内 | 文書 | `./AGENTS.md` | 足す |
| `vp check` と TypeScript の検査からハーネスのディレクトリを外す | 設定 | `./vite.config.ts`、`./tsconfig.node.json` | 足す |
| ハーネスの原本の読み出し (名前の判定・目次) | アダプター | `src/runner/modules/settings/adapter/harness-source.ts` | 作る |
| ハーネスの原本の読み出しのテスト | テスト | `src/runner/modules/settings/adapter/harness-source.test.ts` | 作る |
| 画面のサーバーがアプリのリポジトリの場所を求め、実装スキルの候補を集める処理に渡す。`MANTRA_APP_REPOSITORY` を両方のプロセスで読む | インフラ・共有 | `src/server/main.ts`、`src/server/dev.ts`、`src/server/modules/settings/adapter/dependencies.ts`、`src/server/modules/settings/domain/ports.ts`、`src/shared/env.ts` | 足す |
| 教訓の目次を、ハーネスの原本の読み出しから作る | アダプター | `src/runner/modules/flow/adapter/lesson-repository.ts` | 足す |
| 実装スキルの名前の付け方を、ハーネスの原本から判定する | インフラ | `src/runner/app.ts` | 足す |
| 実装スキルの候補のハーネスの行を、アプリのリポジトリの原本から読む | ユースケース | `src/server/modules/settings/usecase/list-skill-candidates.ts` | 足す |
| 実行を開くたびに、`OpenParams.harness` にハーネスのディレクトリを入れ、会話の実行に追加の指示を渡す | ユースケース | `src/runner/modules/conversation/usecase/run-options.ts`、`src/runner/modules/conversation/usecase/runtime.ts` | 足す |
| `OpenParams.harness` の型 (ハーネスのディレクトリ) | ドメイン | `src/runner/modules/conversation/domain/agent-port.ts` | 足す |
| 会話の実行と一覧だけを取る呼び出しに `options.plugins` を渡す | アダプター | `src/runner/modules/conversation/adapter/claude-agent-sdk.ts` | 足す |
| Codex に、ハーネスのサブエージェントの TOML (`harness/codex-agents/<名前>.toml`) の上書きと `skills/extraRoots/set` を渡す (`features/agent.md`「ハーネスの渡し方」) | アダプター・インフラ | `src/runner/modules/conversation/adapter/codex-app-server.ts`、`src/runner/app.ts` | 足す |
| 追加の指示の文を返す (プラグインの名前は `harness` に固定) | ドメイン | `src/runner/modules/settings/domain/harness-instructions.ts` | 足す |
| ハーネスの改善案の直す先をアプリのリポジトリにし、`harness/` の外を変える差分を断る。強さと検証を緩める判定のパスを `harness/` の形にする (`features/improvements.md`) | ユースケース・ドメイン・アダプター | `src/runner/modules/flow/usecase/improvement-proposals.ts`、`src/runner/modules/flow/domain/improvements.ts`、`src/runner/modules/flow/adapter/improvement-repository.ts`、`src/runner/modules/flow/adapter/improvement-git.ts`、`src/runner/modules/flow/domain/improvement-git-port.ts` | 足す |
| ハーネスの改善案を main に直で反映する (差分の検査、生成物の作り直し、push のやり直し、手元の clone の fast-forward、起動時の後始末) | ユースケース・ドメイン・アダプター | `src/runner/modules/flow/usecase/apply-improvement.ts`、`src/runner/modules/flow/usecase/inspect-harness-diff.ts` | 足す |
| 改善案の直す先の表示 (「このアプリの harness/」) とリポジトリの名前 | UI・アダプター | `src/front/lib/improvement-words.ts`、`src/server/modules/flow/adapter/improvement-read-repository.ts` | 足す |
| 個人の指示のリポジトリの書き方の検査と git の期限を、ハーネスの設定から移す | 共有 | `src/shared/settings/improvement.ts` | 足す |
| 設定の画面と API からハーネスの行を外す | UI・API ハンドラ・ユースケース | `src/front/pages/settings.tsx`、`src/front/lib/settings-store.ts`、`src/front/components/settings/SettingsForm.tsx`、`src/server/modules/settings/adapter/routes.ts`、`src/server/modules/settings/usecase/get-settings.ts`、`src/shared/settings/settings-schema.ts` | 足す |
| マイグレーション (`settings` の 2 つのキー、`improvements` の行、`lesson_candidates` の列) → settings, improvements, lesson_candidates | インフラ | `src/shared/db/schema.ts` | 足す |
| 起動の後始末で `harness/repo.git`・`harness/versions/`・`improvements/repos/harness/` を消す | インフラ | `src/runner/app.ts` | 足す |

次のものを消す。

- ファイル: `src/shared/settings/harness.ts` のうち、ハーネスの設定と取得の状態の部分 (個人の指示のリポジトリが使う、取得元の書き方の検査と git の期限は `src/shared/settings/improvement.ts` に移す)、`src/server/modules/settings/usecase/save-harness.ts`、`src/server/modules/settings/usecase/refresh-harness.ts`、`src/runner/modules/settings/domain/harness-git.ts`、`src/runner/modules/settings/adapter/harness-git.ts`、`src/runner/modules/settings/usecase/harness.ts`、`src/runner/modules/settings/adapter/harness-files.ts`、`src/runner/modules/settings/adapter/harness-test-support.ts`、`src/front/components/settings/harness-refresh.ts`、`e2e/harness-settings.spec.ts`
- ランナーの口 `POST /harness/refresh`・`POST /harness/refresh-and-wait` とランナーの知らせ `harness` (`src/shared/ipc.ts`、`src/runner/modules/conversation/adapter/ipc-routes.ts`、`src/server/ws-hub.ts`)
- `turn_end` の `payload` の `harness` のスキーマ (`src/shared/events.ts`) と、偽物の AI の `plugin_load` (`src/shared/agent-script.ts`、`src/runner/modules/conversation/adapter/scripted-agent.ts`)
- 教訓の根拠の `harness` (`src/runner/modules/flow/domain/lessons.ts`、`src/shared/api/lessons.ts`、`src/server/modules/flow/adapter/lesson-read-repository.ts`)

## エッジケースの決定

1. 空・最小データ: `harness/skills/` が無いときは「ハーネスの原本の読み出し」の決めたとおり「ハーネスが無い」として扱う。`<ハーネスのディレクトリ>` が無いときは、プラグインも追加の指示も渡さない。そのときの会話の AI は、ハーネスのスキルを持たずに動く
2. 上限・境界値: 目次は原本のスキル・サブエージェント・規約をすべて並べ、件数の上限は設けない。Codex 用の TOML は原本のファイル 1 つにつき 1 つ作る。生成のコマンドの期限は 5 分とする
3. エラー時に利用者へ見えるもの: 端末の CLI には知らせない (使わない)。生成のスクリプトは、読めない原本か `name`・`description` の無い原本があれば理由を出して終了コード 1 で終わる。ハーネスの改善案の反映で生成に失敗したときは、反映の失敗として理由を出す (`features/improvements.md`「反映の手順」)
4. 並行操作・二重実行: 反映の回は 1 つずつ行う。生成は反映の作業場所で行い、別の反映が間に入らないようにする
5. 再表示時の整合: 該当なし (画面を持たない)
6. 表示の寿命: 該当なし (画面に出す表示を持たない)
7. 送る前のデータ: 該当なし (入力を持たない)
8. 状態の移り変わり: 会話の途中でハーネスが変わったときの扱いは「実行に渡すもの」に従う。ハーネスはアプリのリポジトリの作業ツリーに 1 つだけあり、版を記録しないので、どの版で動いたかは分からない。Codex のサブエージェントの TOML はコミットした生成物を渡す
9. 自動で進むこと: ハーネスの改善案を反映すると、アプリが生成物を作り直して main に push し、手元の clone を進める。ランナーの起動のたびに、前の版のデータを片付ける
10. 端末と画面をまたぐこと: ハーネスはアプリのリポジトリに 1 つだけで、端末ごとに持たない。会話の AI は、開いた実行ごとにその時点の作業ツリーのハーネスを受け取る
11. 並びと数え方: 該当なし (数えない)
12. 既存への波及: 次の箇所を合わせて変える
    - 設定の画面のハーネスの 2 行と、最初に選ぶ行 (`features/operations.md`「設定の画面」「開く先」)
    - 会話の実行の設定 (`features/runtime.md`「Agent SDK を包む Port」、`features/agent.md`「ハーネスの渡し方」、`features/conversation.md`「AI の実行の設定」)
    - 実装スキルの候補と名前の付け方 (`features/design-implementation.md`)
    - 教訓の目次と根拠 (`features/lessons.md`)
    - ハーネスを直す改善案と反映 (`features/improvements.md`)
    - テスト: 消すファイルに頼るテスト (`src/runner/modules/settings/adapter/harness.test.ts`、`harness-files.test.ts`、`harness-git.test.ts`、`harness-integration.test.ts`、`src/shared/settings/harness.test.ts`、`harness.prop.test.ts`、`src/front/components/settings/harness-refresh.prop.test.ts`、`e2e/harness-settings.spec.ts`) も合わせて消す
    - テスト: 次のテストを、ハーネスの渡し方、原本の読み出し、直す先に合わせて書き換える。`src/runner/modules/settings/domain/harness-instructions.test.ts`、`src/runner/modules/conversation/adapter/claude-agent-sdk.test.ts`、`codex-app-server.test.ts`、`scripted-agent.test.ts`、`complete-design.integration.test.ts`、`status-line-integration.test.ts`、`src/runner/modules/conversation/domain/implementation-request.test.ts`、`src/server/modules/settings/adapter/skill-candidates.integration.test.ts`、`settings.integration.test.ts`、`src/server/modules/flow/adapter/lesson-routes.test.ts`、`src/runner/modules/flow/lesson-integration.test.ts`、`src/runner/modules/flow/improvement-integration.test.ts`、`src/runner/modules/flow/domain/improvements.test.ts`、`src/runner/modules/flow/adapter/improvement-git.test.ts`、`src/server/modules/stock/adapter/entrypoint.test.ts`、`src/front/pages/settings.test.tsx`、`src/front/desktop.test.tsx`、`src/front/components/settings/project-section.test.tsx`、`KeymapSettings.test.tsx`、`src/front/pages/help-conversation.test.tsx`、`settings-restore.test.tsx`、`settings-implementation-skill.test.tsx`、`src/front/lib/settings-store.test.ts`、`src/front/lib/improvement-words.test.ts`
    - テスト: `src/shared/settings/harness.prop.test.ts` の検査は、`src/shared/settings/improvement.ts` に移す関数のテストとして `src/shared/settings/improvement.test.ts` に移す
    - 旧い版との混在は、上の「前の版のデータの片付け」で扱う

## テスト方針

| 受け入れ基準 (docs/design/USECASES.md) | レベル |
| --- | --- |
| （US-086）アプリのリポジトリの harness の原本を直して main に入れると、次に始まる会話の AI にそのハーネスがプラグインとして渡る | 結合 |
| （US-086）会話を始めると、Claude Code にはアプリのリポジトリの harness がプラグインとして渡る | 単体 |
| （US-086）一覧だけを取る呼び出しにも、会話の実行と同じハーネスのプラグインを渡す。1 回きりの呼び出しには渡さない | 単体 |
| （US-086）会話の AI の実行には、名前に harness: の付いたスキル (例: harness:dev-impl) を使うよう指示が渡る | 単体 |
| （US-086）ハーネスのディレクトリが無いときは、プラグインを渡さず、追加の指示も渡さない | 単体 |
| （US-086）ハーネスの改善案の差分は、harness/ の外のファイルを変えられない | 単体 |
| （US-086）設定の「全体」に、ハーネスのリポジトリと版の行が出ない | 単体 |
| （US-086）前の版のハーネスの設定と取得したハーネスがある状態で mantra を更新すると、設定と取得したハーネスが消え、レビュー待ちのハーネスの改善案に結びついていた教訓が改善案の対象に戻る | 結合 |

E2E 対象動線: なし (設定画面のハーネスの行が減るだけで、確かめる操作の流れが無い)

- 結合は、本物の SQLite と Agent SDK の偽物 (`ScriptedAgent`) で確かめる。偽物が `OpenParams` を覚える決まりは `features/runtime.md`「偽物 (`ScriptedAgent`)」に従う
- `options.plugins` の組み立ては、Agent SDK の `query` を偽物にした `claude-agent-sdk.ts` のアダプタのテストで確かめる。結合のテストは `OpenParams` までしか見ないためである
- 移行の結合は、本物の SQLite と一時ディレクトリの状態のディレクトリで確かめる

## 依拠する外部事実

| 確かめた事柄 | 確かめた版と日付 | 確かめ方 |
| --- | --- | --- |
| Agent SDK は、`plugins` で渡したローカルのプラグインを読み込み、そのスキルをプラグインの名前の付いた `harness:<スキル名>` で使わせる。端末用に入れた同じ名前のプラグインがあっても、渡した方が読み込まれる | — | FEASIBILITY.md「PoC 結果 > agent-sdk-harness-plugin」 |
| Codex の app-server は、`skills/extraRoots/set` に渡したディレクトリの `skills/` の下のスキルを一覧に出し、`agents.<名前>.config_file` の上書きでサブエージェントの定義を使う | codex-cli 0.177.1 | FEASIBILITY.md「PoC 結果 > codex-harness-runtime-dir」 |
| Codex は、Claude Code の形式の `SKILL.md` (`allowed-tools` や `model` の欄がある) をそのままスキルとして読める。プラグインの定義の無いディレクトリでも、`skills/` の下のスキルを `skills/extraRoots/set` で読める | codex-cli 0.178.0、2026-12-23 | 使い捨ての `CODEX_HOME` と app-server で、`skills/hello/SKILL.md` に Claude Code の欄を書いたディレクトリを `skills/extraRoots/set` に渡し、`skills/list` に `hello` が出ることを見た |
| Codex の `agents.<名前>.config_file` は TOML のファイルしか読まない。md のファイルを渡すと TOML として読めずに失敗する | codex-cli 0.178.0、2026-12-23 | app-server を md のファイルを指す設定で起動し、TOML の構文エラーで止まることを見た |
